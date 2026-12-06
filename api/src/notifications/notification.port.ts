import { Injectable, Logger } from '@nestjs/common';

/**
 * Seam between callers (AuthService, PaymentsService) and whatever actually
 * delivers a push (specs/003-forgot-password-otp-reset tasks.md T004,
 * specs/009-order-fcm-push-notifications research.md §4).
 * `FcmNotificationAdapter` (fcm-notification.adapter.ts) is the real
 * implementation, wired in NotificationsModule via a factory provider that
 * falls back to this file's `LoggingNotificationAdapter` when Firebase isn't
 * configured (003's User Story 3 / SC-006 and 009's Assumptions both commit
 * to best-effort delivery with an always-available in-app fallback, so an
 * unconfigured Firebase is never a hard blocker for either).
 */
export abstract class NotificationPort {
  abstract sendPasswordResetCode(userId: string, code: string): Promise<void>;

  /**
   * Sent when the PAYMENT succeeds — the order now exists and is paid for,
   * but the kitchen has not cooked it yet.
   *
   * Split out from sendOrderReadyNotification, which this call used to be.
   * That message says "Order Ready for Pickup!", and firing it at payment
   * time told the diner their food was waiting while it was still being
   * made. Now that staff mark an order ready explicitly, "ready" can mean
   * what it says and this one only confirms the payment.
   *
   * Still carries the pickup code: it is generated at this moment and the
   * diner is accustomed to finding it in this notification.
   *
   * Returns whether at least one device was reached, so the caller knows
   * which `order_audit_logs` event to write — but never throws, since a
   * delivery failure must never affect the webhook's own response (FR-006).
   */
  abstract sendOrderConfirmedNotification(userId: string, orderId: string, otp: string): Promise<{ sent: boolean }>;

  /**
   * specs/009 FR-004/FR-006/FR-010. Sent when STAFF mark the order ready —
   * the food is on the counter and the diner should come and collect it.
   * Same never-throws contract as above.
   */
  abstract sendOrderReadyNotification(userId: string, orderId: string, otp: string): Promise<{ sent: boolean }>;

  /**
   * Sent to STAFF, not to the diner — the only NotificationPort call that
   * fans out to people other than the subject of the event.
   *
   * Fires on the same payment-success transition as
   * sendOrderConfirmedNotification, because that is the moment the order
   * becomes real work: it is paid for, it has entered the Incoming Orders
   * queue, and somebody needs to start cooking. Deliberately NOT at order
   * creation — an order sitting in `payment_pending` may never be paid,
   * and calling staff to the counter for one would train them to ignore
   * the alert.
   *
   * `reference` is the short order id staff see on their own queue, so the
   * notification and the screen it opens agree on what to call the order.
   *
   * Same never-throws, best-effort contract as the diner-facing sends: the
   * Incoming Orders screen reloads on focus regardless, so a missed push
   * delays staff noticing an order but can never lose it.
   */
  abstract sendNewOrderToStaff(
    companyId: string,
    orderId: string,
    reference: string,
    itemCount: number,
  ): Promise<{ sent: boolean }>;

  /**
   * The counterpart to sendNewOrderToStaff: the diner cancelled inside the
   * cancellation window and the kitchen must stop. Same audience, same
   * best-effort contract — but its own sound and channel on the device,
   * because "start cooking" and "stop cooking" must not be
   * indistinguishable to someone who only hears the phone from across a
   * kitchen.
   *
   * Only sent for an order that actually reached the Incoming Orders queue
   * (i.e. was paid for). A never-paid order being abandoned is not news.
   */
  abstract sendOrderCancelledToStaff(
    companyId: string,
    orderId: string,
    reference: string,
    itemCount: number,
  ): Promise<{ sent: boolean }>;

  /**
   * specs/014-msg91-sms-otp-mobile-verification FR-007 — the one exception
   * in this codebase to every other NotificationPort call being keyed by an
   * existing `users` row: no account exists yet at this point in
   * registration, so this sends directly to a raw token supplied by the
   * mobile client rather than looking anything up via DevicesService.
   * Best-effort (never throws) — AuthService.sendMobileVerification decides
   * what to do when this comes back `{ sent: false }`. `mobileNumber` rides
   * along in the push payload (not used for delivery, only correlation) —
   * kept even though the code is now shown in a visible notification body
   * rather than auto-filled, since it's still a harmless, useful
   * correlation key for any future tap-handling. A visible `notification`
   * (title/body), unlike every other NotificationPort push: the student
   * reads and types the code themselves rather than the app auto-filling
   * it, so it must actually show up in the system tray. `ttlMinutes` is
   * interpolated into that body text ("Valid for N mins") from the same
   * config value the OTP itself expires by, so the message can never claim
   * a validity window that doesn't match reality.
   */
  abstract sendMobileVerificationPush(
    fcmToken: string,
    code: string,
    mobileNumber: string,
    ttlMinutes: number,
  ): Promise<{ sent: boolean }>;
}

/** Fallback used when Firebase isn't configured — see NotificationsModule. */
@Injectable()
export class LoggingNotificationAdapter extends NotificationPort {
  private readonly logger = new Logger(LoggingNotificationAdapter.name);

  async sendPasswordResetCode(userId: string): Promise<void> {
    // Never logs the code itself (spec.md Assumptions: "treated with the
    // same handling care as a password").
    this.logger.log(`Password-reset push suppressed (Firebase not configured) for user ${userId}`);
  }

  async sendOrderConfirmedNotification(userId: string, orderId: string): Promise<{ sent: boolean }> {
    this.logger.log(`Order-confirmed push suppressed (Firebase not configured) for user ${userId}, order ${orderId}`);
    return { sent: false };
  }

  async sendOrderReadyNotification(userId: string, orderId: string): Promise<{ sent: boolean }> {
    this.logger.log(`Order-ready push suppressed (Firebase not configured) for user ${userId}, order ${orderId}`);
    return { sent: false };
  }

  async sendNewOrderToStaff(companyId: string, orderId: string): Promise<{ sent: boolean }> {
    this.logger.log(
      `New-order staff push suppressed (Firebase not configured) for company ${companyId}, order ${orderId}`,
    );
    return { sent: false };
  }

  async sendOrderCancelledToStaff(companyId: string, orderId: string): Promise<{ sent: boolean }> {
    this.logger.log(
      `Order-cancelled staff push suppressed (Firebase not configured) for company ${companyId}, order ${orderId}`,
    );
    return { sent: false };
  }

  async sendMobileVerificationPush(): Promise<{ sent: boolean }> {
    this.logger.log('Mobile-verification push fallback suppressed (Firebase not configured)');
    return { sent: false };
  }
}
