import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging, Message, MulticastMessage } from 'firebase-admin/messaging';
import { NotificationPort } from './notification.port';
import { DevicesService } from '../devices/devices.service';

const FIREBASE_APP_NAME = 'genzfeast-fcm';

/**
 * Who gets called to the kitchen. `company_admin` is included alongside
 * `company_staff` because in a small canteen the admin IS the person behind
 * the counter — and an admin who finds it noisy can mute the channel from
 * Android's own notification settings, which a staff member who needs it
 * cannot undo for themselves.
 */
const STAFF_ALERT_ROLES = ['company_staff', 'company_admin'];

/**
 * Must match `CHANNEL_ID` in mobile/src/notifications/newOrderNotifications.ts
 * and the res/raw filename respectively. See sendNewOrderToStaff on why
 * both are sent and why the channel id is versioned.
 */
const NEW_ORDER_CHANNEL_ID = 'new-orders-v1';
const NEW_ORDER_SOUND = 'new_order';

/**
 * A SEPARATE channel, not the new-order one with a different sound.
 * Android binds sound to the channel, so sharing a channel would mean both
 * events played the same tone — and staff hearing the phone from across a
 * kitchen must be able to tell "start cooking" from "stop cooking" without
 * walking over to read it. A separate channel also lets them tune or mute
 * the two independently.
 */
const ORDER_CANCELLED_CHANNEL_ID = 'order-cancelled-v1';
const ORDER_CANCELLED_SOUND = 'order_cancelled';

/**
 * Real Firebase Cloud Messaging delivery for specs/003-forgot-password-otp-reset's
 * FR-003 — the only NotificationPort call site that exists in this codebase
 * so far. NotificationsModule only provides this adapter when
 * FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY are all present; otherwise it
 * falls back to LoggingNotificationAdapter (see notifications.module.ts).
 */
@Injectable()
export class FcmNotificationAdapter extends NotificationPort {
  private readonly logger = new Logger(FcmNotificationAdapter.name);
  private app: App | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly devicesService: DevicesService,
  ) {
    super();
  }

  private getApp(): App {
    if (this.app) {
      return this.app;
    }
    const existing = getApps().find((a) => a.name === FIREBASE_APP_NAME);
    if (existing) {
      this.app = existing;
      return existing;
    }
    this.app = initializeApp(
      {
        credential: cert({
          projectId: this.configService.getOrThrow<string>('FIREBASE_PROJECT_ID'),
          clientEmail: this.configService.getOrThrow<string>('FIREBASE_CLIENT_EMAIL'),
          // The service-account JSON's private_key contains literal "\n"
          // sequences once it round-trips through an env var — firebase-admin
          // needs real newlines.
          privateKey: this.configService.getOrThrow<string>('FIREBASE_PRIVATE_KEY').replace(/\\n/g, '\n'),
        }),
      },
      FIREBASE_APP_NAME,
    );
    return this.app;
  }

  /**
   * specs/003-forgot-password-otp-reset (revised) — the FCM branch of the
   * per-Company `is_sms` routing (AuthService.requestPasswordReset calls
   * this when the requesting user's own Company has `is_sms=false`, or as a
   * fallback if an `is_sms=true` Company's MSG91 send fails). A visible
   * `notification`, matching sendMobileVerificationPush's own shape — the
   * user reads the code off the notification and types it in themselves,
   * the same way they would off an SMS; there is no auto-fill on the client
   * side and no silent/data-only push anymore.
   */
  async sendPasswordResetCode(userId: string, code: string): Promise<void> {
    const tokens = await this.devicesService.listTokensForUser(userId);
    if (tokens.length === 0) {
      this.logger.warn(`No registered devices for user ${userId} — password-reset push not delivered`);
      return;
    }

    await this.sendMulticast(userId, tokens, {
      tokens,
      notification: {
        title: 'GenzFeast Password Reset',
        body: `Your password reset code is ${code}`,
      },
      data: { type: 'password_reset', code },
      android: { priority: 'high' },
      apns: { headers: { 'apns-priority': '10' } },
    });
  }

  /**
   * specs/009 FR-004/FR-007. A visible notification (unlike the password-reset
   * data-only message) — this isn't a sensitive one-way secret in the same
   * sense, and FR-004 wants it "announcing" the order. `data.order_id` is
   * what the mobile tap-handler reads to deep-link to that order's detail
   * (research.md §6); the pickup code rides in the visible body text.
   */
  async sendOrderConfirmedNotification(userId: string, orderId: string, otp: string): Promise<{ sent: boolean }> {
    const tokens = await this.devicesService.listTokensForUser(userId);
    if (tokens.length === 0) {
      this.logger.warn(
        `No registered devices for user ${userId} — order-confirmed push not delivered (order ${orderId})`,
      );
      return { sent: false };
    }

    // Says "confirmed", not "ready": at this point payment has cleared but
    // the kitchen has not started. `data.type` is distinct too, so the
    // mobile tap-handler can tell the two apart.
    const { successCount } = await this.sendMulticast(userId, tokens, {
      tokens,
      notification: {
        title: 'Order confirmed',
        body: `We'll tell you when it's ready. Your pickup code: ${otp}`,
      },
      data: { type: 'order_confirmed', order_id: orderId },
      android: { priority: 'high' },
    });

    return { sent: successCount > 0 };
  }

  /** Fired by STAFF marking the order ready — the food is actually on the counter now. */
  async sendOrderReadyNotification(userId: string, orderId: string, otp: string): Promise<{ sent: boolean }> {
    const tokens = await this.devicesService.listTokensForUser(userId);
    if (tokens.length === 0) {
      this.logger.warn(`No registered devices for user ${userId} — order-ready push not delivered (order ${orderId})`);
      return { sent: false };
    }

    const { successCount } = await this.sendMulticast(userId, tokens, {
      tokens,
      notification: {
        title: 'Order Ready for Pickup!',
        body: `Show this code at the counter: ${otp}`,
      },
      data: { type: 'order_ready', order_id: orderId },
      android: { priority: 'high' },
    });

    return { sent: successCount > 0 };
  }

  /**
   * The staff alert. Three things make this message different from every
   * other send here, all of them so it can interrupt someone who is working:
   *
   *  - `channel_id` must name the mobile app's own high-importance
   *    `new-orders-v1` channel. Android 8+ takes sound, vibration and
   *    heads-up behaviour from the CHANNEL, not from the payload, so a
   *    message without this lands on the default channel and plays the
   *    ordinary notification tone — the custom sound would simply never be
   *    heard. The id is duplicated between here and
   *    mobile/src/notifications/newOrderNotifications.ts because FCM has no
   *    way to share a constant across the two; if that file bumps to -v2,
   *    this must follow in the same change.
   *  - `sound` is for Android 7 and below, which has no channels and reads
   *    the per-message value instead. Named without its file extension, as
   *    Android expects.
   *  - `notification_priority`/`priority` high, so it is delivered
   *    immediately rather than batched into a doze window — the whole point
   *    is that it arrives while the food still needs cooking.
   */
  async sendNewOrderToStaff(
    companyId: string,
    orderId: string,
    reference: string,
    itemCount: number,
  ): Promise<{ sent: boolean }> {
    const tokens = await this.devicesService.listTokensForCompanyRoles(companyId, STAFF_ALERT_ROLES);
    if (tokens.length === 0) {
      this.logger.warn(`No registered staff devices for company ${companyId} — new-order push not delivered (order ${orderId})`);
      return { sent: false };
    }

    const items = `${itemCount} item${itemCount === 1 ? '' : 's'}`;
    const { successCount } = await this.sendMulticast(`company ${companyId} staff`, tokens, {
      tokens,
      notification: {
        title: 'New order received',
        body: `Order ${reference} · ${items} · ready to prepare`,
      },
      data: { type: 'new_order', order_id: orderId },
      android: {
        priority: 'high',
        notification: {
          channelId: NEW_ORDER_CHANNEL_ID,
          sound: NEW_ORDER_SOUND,
          priority: 'high',
          defaultVibrateTimings: false,
          vibrateTimingsMillis: [0, 250, 400, 250],
        },
      },
    });

    return { sent: successCount > 0 };
  }

  /** The cancellation counterpart — see sendNewOrderToStaff for why each
      Android field is set the way it is. */
  async sendOrderCancelledToStaff(
    companyId: string,
    orderId: string,
    reference: string,
    itemCount: number,
  ): Promise<{ sent: boolean }> {
    const tokens = await this.devicesService.listTokensForCompanyRoles(companyId, STAFF_ALERT_ROLES);
    if (tokens.length === 0) {
      this.logger.warn(
        `No registered staff devices for company ${companyId} — order-cancelled push not delivered (order ${orderId})`,
      );
      return { sent: false };
    }

    const items = `${itemCount} item${itemCount === 1 ? '' : 's'}`;
    const { successCount } = await this.sendMulticast(`company ${companyId} staff`, tokens, {
      tokens,
      notification: {
        title: 'Order cancelled',
        body: `Order ${reference} · ${items} · stop preparing`,
      },
      data: { type: 'order_cancelled', order_id: orderId },
      android: {
        priority: 'high',
        notification: {
          channelId: ORDER_CANCELLED_CHANNEL_ID,
          sound: ORDER_CANCELLED_SOUND,
          priority: 'high',
          defaultVibrateTimings: false,
          // Three short pulses against the new-order alert's two long ones
          // — distinguishable by feel, not just by sound.
          vibrateTimingsMillis: [0, 150, 150, 150, 150, 150],
        },
      },
    });

    return { sent: successCount > 0 };
  }

  /**
   * specs/014-msg91-sms-otp-mobile-verification FR-007. Deliberately a
   * single raw-token `send()`, not `sendMulticast` — this targets exactly
   * the one device the mobile client supplied its own `fcm_token` from,
   * never a `DevicesService` lookup (no `userId` exists yet at this point
   * in registration). Unlike sendPasswordResetCode's data-only shape, this
   * carries a visible `notification` — the student reads the code off the
   * notification and types it in themselves, there's no auto-fill on the
   * client side. `data.code`/`data.mobile_number` still ride along for
   * correlation (see NotificationPort's doc comment), not for delivery.
   */
  async sendMobileVerificationPush(
    fcmToken: string,
    code: string,
    mobileNumber: string,
    ttlMinutes: number,
  ): Promise<{ sent: boolean }> {
    const message: Message = {
      token: fcmToken,
      notification: {
        title: 'GenzFeast Registration OTP',
        body: `DO NOT SHARE: Your Registration OTP is ${code} (Valid for ${ttlMinutes} mins)`,
      },
      data: { type: 'mobile_verification', code, mobile_number: mobileNumber },
      android: { priority: 'high' },
      apns: { headers: { 'apns-priority': '10' } },
    };

    try {
      await getMessaging(this.getApp()).send(message);
      return { sent: true };
    } catch (error) {
      this.logger.warn(`Mobile-verification push failed for a raw token: ${(error as Error).message}`);
      return { sent: false };
    }
  }

  /** `subject` appears in failure logs only — a user id, or a description
      of the audience for a fan-out that isn't keyed to one user. */
  private async sendMulticast(
    subject: string,
    tokens: string[],
    message: MulticastMessage,
  ): Promise<{ successCount: number }> {
    const response = await getMessaging(this.getApp()).sendEachForMulticast(message);
    await Promise.all(
      response.responses.map((result, index) => {
        if (result.success) {
          return undefined;
        }
        this.logger.warn(`FCM send failed for a device of ${subject}: ${result.error?.message}`);
        // A dead token is permanently unusable — stop sending to it, the
        // same "supersede the stale one" spirit data-model.md's upsert
        // already applies at registration time.
        const deadTokenCodes = ['messaging/invalid-registration-token', 'messaging/registration-token-not-registered'];
        if (result.error && deadTokenCodes.includes(result.error.code)) {
          return this.devicesService.removeToken(tokens[index]);
        }
        return undefined;
      }),
    );
    return { successCount: response.successCount };
  }
}
