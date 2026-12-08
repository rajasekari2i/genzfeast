import { randomUUID } from 'crypto';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { TenantContext, TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { RazorpayService } from '../payments/razorpay.service';
import { NotificationPort } from '../notifications/notification.port';
// Pure derivations shared with the staff queue, so a cancellation alert
// names the order exactly as the row staff are about to lose does.
import { toItemCount, toReference } from './staff-orders.mapper';
import { PlaceOrderRequestDto } from './dto/place-order.dto';
import { PaymentCancelledDto } from './dto/payment-cancelled.dto';
import {
  CANCELLABLE_STATUSES,
  OrderDetailResponse,
  OrderItemSnapshot,
  OrderResponse,
  OrderWithPaymentSessionResponse,
  ProductForBrowsingResponse,
  toOrderDetailResponse,
  toOrderResponse,
  toOrderWithPaymentSessionResponse,
} from './student-orders.mapper';

const UNRESOLVED_STATUSES = ['payment_pending', 'payment_failed'];

/**
 * "5 minutes" / "90 seconds" — whatever the deployment actually configured,
 * phrased for a diner rather than echoing a raw seconds count at them.
 */
function describeWindow(seconds: number): string {
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

/** specs/008-my-orders-history-upcoming research.md §1/§4 — a query-param filter, not separate endpoints. */
export type OrdersView = 'upcoming' | 'history';

/**
 * The one status list the two views are built from: an order the diner is
 * still waiting on. `order_ready` belongs here, not in history — the food
 * is waiting on the counter, which is the most "upcoming" an order ever
 * gets.
 */
const UPCOMING_STATUSES = ['payment_pending', 'order_placed', 'order_ready'];

/** Shape matches contracts/openapi.yaml's UnavailableItemsError — HttpExceptionFilter preserves extra fields on a non-string exception response. */
export class UnavailableItemsException extends ConflictException {
  constructor(unavailableProductIds: string[]) {
    super({
      message: 'One or more items in your cart are no longer available',
      unavailable_product_ids: unavailableProductIds,
    });
  }
}

/**
 * specs/006-student-browse-cart-checkout. Every method is scoped to
 * `ctx.companyId`/`ctx.userId` — RolesGuard restricts every route here to
 * `student`, and `ctx` (from the verified JWT via TenantContextInterceptor)
 * already carries that student's own real identity, so it's passed directly
 * to `runInTenantContext` throughout (no system-actor bypass anywhere in
 * this module — that only exists in PaymentsService, for the webhook).
 */
@Injectable()
export class StudentOrdersService {
  private readonly logger = new Logger(StudentOrdersService.name);

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly razorpayService: RazorpayService,
    private readonly configService: ConfigService,
    // NotificationsModule is already imported by OrdersModule for
    // StaffOrdersService's order-ready push, so this resolves without a
    // module change — see that module's own note on why a missing import
    // here fails at boot rather than at compile time.
    private readonly notificationPort: NotificationPort,
  ) {}

  /** FR-001/FR-002: every non-removed product, sold-out ones included and clearly flagged. */
  async listProducts(ctx: TenantContext): Promise<ProductForBrowsingResponse[]> {
    const products = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.product.findMany({
        where: { companyId: ctx.companyId as string, isDeleted: false },
        orderBy: { name: 'asc' },
      }),
    );
    return products.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      image_url: p.imageUrl,
      price: p.price,
      is_veg: p.isVeg,
      is_soldout: p.isSoldout,
    }));
  }

  /**
   * ORDER_CANCELLATION_WINDOW_SECONDS, read per call rather than cached:
   * it is cheap, and a cached copy would quietly ignore a config change
   * until the process restarted. 0 means the feature is off.
   */
  private get cancellationWindowSeconds(): number {
    return this.configService.get<number>('ORDER_CANCELLATION_WINDOW_SECONDS') ?? 0;
  }

  /** `view` omitted preserves specs/006's original unfiltered behavior (research.md §1). */
  async listOrders(ctx: TenantContext, view?: OrdersView): Promise<OrderResponse[]> {
    const orders = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.order.findMany({
        where: {
          userId: ctx.userId as string,
          companyId: ctx.companyId as string,
          // History is the COMPLEMENT of upcoming, not a second allow-list.
          // It used to be ['delivered', 'payment_failed', 'cancelled'], which
          // meant any status in neither list — a legacy value, or one a
          // later feature introduces before someone remembers to edit this
          // line — was invisible in BOTH tabs. An order the diner placed
          // must always be somewhere. `cancelled` is now covered for free,
          // as is anything else that is not still in flight.
          ...(view && {
            status: view === 'upcoming' ? { in: UPCOMING_STATUSES } : { notIn: UPCOMING_STATUSES },
          }),
        },
        orderBy: { createdAt: 'desc' },
      }),
    );
    return orders.map((order) => toOrderResponse(order, this.cancellationWindowSeconds));
  }

  /**
   * Diner-initiated cancellation, within ORDER_CANCELLATION_WINDOW_SECONDS
   * of placing. This reopens what BRD §11 recorded as a closed V1 boundary
   * — `cancelled` had existed in the schema and in My Orders' History
   * filter since specs/006 with nothing able to write it.
   *
   * Three refusals, each a 409 with its own message, because the diner can
   * act on the difference:
   *   - past the window   the one the product rule is about
   *   - wrong status      already cooked (order_ready) or handed over
   *   - already cancelled pressing twice, or two devices at once
   *
   * A 404 (never 403) for someone else's order, matching getOrder — a
   * stranger's order id must not be confirmable by probing this endpoint.
   *
   * NOT a refund. The order may well be paid for (order_placed means the
   * webhook cleared it), and this platform has no automated refund path in
   * V1 — `payment_status` is deliberately left as it was, so the row still
   * records that money moved, and the audit event is what a human
   * reconciles against Razorpay's dashboard. Cancelling does not make the
   * diner whole on its own, and nothing here pretends otherwise.
   */
  async cancelOrder(ctx: TenantContext, orderId: string): Promise<OrderResponse> {
    const windowSeconds = this.cancellationWindowSeconds;

    const order = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.order.findFirst({ where: { id: orderId, userId: ctx.userId as string, companyId: ctx.companyId as string } }),
    );
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.status === 'cancelled') {
      throw new ConflictException('This order has already been cancelled.');
    }
    if (!CANCELLABLE_STATUSES.includes(order.status)) {
      throw new ConflictException('This order can no longer be cancelled — it is already being handed over.');
    }

    // The window check is here and not in the RLS policy: it is a product
    // rule read from configuration, not an invariant of the data. The
    // message states the configured window rather than a hard-coded "5
    // minutes", so it can never contradict what the deployment allows.
    const deadline = order.createdAt.getTime() + windowSeconds * 1000;
    if (windowSeconds <= 0 || Date.now() > deadline) {
      throw new ConflictException(
        `An order can only be cancelled within ${describeWindow(windowSeconds)} of placing it.`,
      );
    }

    const cancelled = await this.tenantPrisma.runInTenantContext(ctx, async (tx) => {
      // Re-checked atomically against the same status list, exactly as
      // retryPayment does: a webhook or a staff "ready" can move the order
      // between the read above and this write, and without the guard
      // Prisma throws an unhandled P2025 instead of a proper 409.
      let row;
      try {
        row = await tx.order.update({
          where: { id: order.id, status: { in: CANCELLABLE_STATUSES } },
          data: { status: 'cancelled', updatedBy: ctx.userId },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          throw new ConflictException('This order can no longer be cancelled — it is already being handed over.');
        }
        throw error;
      }
      await tx.orderAuditLog.create({
        data: {
          orderId: row.id,
          companyId: row.companyId,
          eventType: 'order_cancelled_by_diner',
          performedBy: ctx.userId,
        },
      });
      return row;
    });

    // Staff are told only when there was something for them to stop doing.
    // A never-paid order (payment_pending/payment_failed) never reached the
    // Incoming Orders queue, so an alert about it would be noise — and a
    // noisy alert is one staff learn to ignore.
    if (order.status === 'order_placed') {
      const { sent } = await this.notificationPort
        .sendOrderCancelledToStaff(
          cancelled.companyId,
          cancelled.id,
          toReference(cancelled.id),
          toItemCount(cancelled.items),
        )
        .catch(() => ({ sent: false }));

      await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
        tx.orderAuditLog.create({
          data: {
            orderId: cancelled.id,
            companyId: cancelled.companyId,
            eventType: sent ? 'order_cancelled_notification_sent' : 'order_cancelled_notification_failed',
            performedBy: ctx.userId,
          },
        }),
      );
    }

    return toOrderResponse(cancelled, windowSeconds);
  }

  /**
   * The diner closed the Razorpay sheet without paying.
   *
   * Razorpay delivers no webhook when a user simply dismisses checkout, so
   * without this the order sat in `payment_pending` forever: stuck in My
   * Orders' Upcoming tab, and still occupying the diner's single
   * unresolved-order slot, which blocked them from ordering anything else.
   *
   * This is the one place a CLIENT influences order status, so it is kept
   * as narrow as the claim deserves:
   *
   *   - It can only ever move payment_pending -> payment_cancelled. It
   *     cannot mark anything successful, which is the invariant that
   *     actually matters (CLAUDE.md: only the webhook finalizes an order).
   *     RLS enforces the same transition independently.
   *   - The move is conditional on the row STILL being payment_pending, so
   *     a webhook that finalized the order microseconds earlier wins.
   *   - It is provisional even after it succeeds: PaymentsService lets a
   *     later success webhook reclaim a payment_cancelled order, because a
   *     dismissal can race a payment that genuinely went through. A client
   *     saying "I abandoned" is a hint, never the last word.
   *
   * Idempotent and quiet by design — this is called from a catch block on
   * the client, where there is nothing useful to show a diner who has
   * already walked away. Any status other than payment_pending is simply
   * left alone.
   */
  async markPaymentCancelled(
    ctx: TenantContext,
    orderId: string,
    diagnostics?: PaymentCancelledDto,
  ): Promise<OrderResponse> {
    const order = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.order.findFirst({ where: { id: orderId, userId: ctx.userId as string, companyId: ctx.companyId as string } }),
    );
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.status !== 'payment_pending') {
      // Already resolved one way or another — a webhook got there first, or
      // this is a duplicate call. Report the order as it stands rather than
      // erroring: the client is in a catch block and cannot act on a 409.
      return toOrderResponse(order, this.cancellationWindowSeconds);
    }

    const gatewayErrorCode = diagnostics?.gateway_error_code;
    if (gatewayErrorCode !== undefined) {
      // WARN, not LOG: this is the signal for the intermittent "Uh! oh!
      // Something went wrong" sheet on a first payment. The description is
      // the SDK's own and is the only place it is retained.
      this.logger.warn(
        `Razorpay sheet reported an error for order ${orderId} — code ${gatewayErrorCode}: ` +
          `${diagnostics?.gateway_error_description ?? '(no description)'}`,
      );
    }

    const updated = await this.tenantPrisma.runInTenantContext(ctx, async (tx) => {
      let row;
      try {
        row = await tx.order.update({
          where: { id: order.id, status: 'payment_pending' },
          data: { status: 'payment_cancelled', paymentStatus: 'cancelled', updatedBy: ctx.userId },
        });
      } catch (error) {
        // P2025 means the status changed under us between the read above
        // and this write — the webhook won the race, which is the correct
        // outcome. Not an error for the caller.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          return null;
        }
        throw error;
      }
      await tx.orderAuditLog.create({
        data: {
          orderId: row.id,
          companyId: row.companyId,
          // The status is identical either way; only the LABEL differs, so
          // a checkout the diner walked away from can be told apart from
          // one the gateway itself failed. `order_audit_logs` has no detail
          // column and is append-only by design, so the code rides in the
          // event name — the full description goes to the server log
          // below, which is the only place with room for it.
          eventType: gatewayErrorCode === undefined
            ? 'payment_cancelled_by_diner'
            : `payment_cancelled_gateway_code_${gatewayErrorCode}`,
          performedBy: ctx.userId,
        },
      });
      return row;
    });

    if (!updated) {
      const current = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
        tx.order.findFirstOrThrow({ where: { id: orderId, userId: ctx.userId as string } }),
      );
      return toOrderResponse(current, this.cancellationWindowSeconds);
    }
    return toOrderResponse(updated, this.cancellationWindowSeconds);
  }

  /** 404 (never 403) for a foreign/nonexistent order, so cross-student access reveals nothing (FR-013/FR-017). */
  async getOrder(ctx: TenantContext, orderId: string): Promise<OrderDetailResponse> {
    const order = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.order.findFirst({ where: { id: orderId, userId: ctx.userId as string, companyId: ctx.companyId as string } }),
    );
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    return toOrderDetailResponse(order, this.cancellationWindowSeconds);
  }

  /**
   * FR-008/FR-009/FR-016/FR-020, research.md §2/§3. Returns the existing
   * unresolved order (200-equivalent, controller sets status) instead of
   * inserting a second one; otherwise re-validates every item server-side
   * and builds the immutable snapshot from that data alone — the request's
   * own price/name (there is none — see PlaceOrderRequestDto) never factors
   * in. The Razorpay call happens OUTSIDE any DB transaction (a network
   * round-trip has no business holding a Postgres transaction open); the
   * order row is inserted once, already carrying its gateway ref, rather
   * than insert-then-update.
   */
  async placeOrder(
    ctx: TenantContext,
    dto: PlaceOrderRequestDto,
  ): Promise<{ order: OrderWithPaymentSessionResponse; created: boolean }> {
    const existing = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.order.findFirst({
        where: { userId: ctx.userId as string, companyId: ctx.companyId as string, status: { in: UNRESOLVED_STATUSES } },
      }),
    );
    if (existing) {
      return { order: toOrderWithPaymentSessionResponse(existing, this.cancellationWindowSeconds), created: false };
    }

    const productIds = dto.items.map((item) => item.product_id);
    const products = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.product.findMany({ where: { id: { in: productIds }, companyId: ctx.companyId as string } }),
    );
    const productsById = new Map(products.map((p) => [p.id, p]));

    const unavailableProductIds = dto.items
      .filter((item) => {
        const product = productsById.get(item.product_id);
        return !product || product.isDeleted || product.isSoldout;
      })
      .map((item) => item.product_id);
    if (unavailableProductIds.length > 0) {
      throw new UnavailableItemsException(unavailableProductIds);
    }

    const items: OrderItemSnapshot[] = dto.items.map((item) => {
      // Guaranteed present — checked above.
      const product = productsById.get(item.product_id)!;
      return {
        product_id: product.id,
        name: product.name,
        price: product.price,
        quantity: item.quantity,
        line_total: product.price * item.quantity,
      };
    });
    const itemsTotal = items.reduce((sum, item) => sum + item.line_total, 0);
    // Read from server config, never from the request — same rule as the
    // product prices re-read above. The mobile build renders its own copy
    // of this number for the cart line, but this is the one that is
    // charged, and it is what gets stored on the order.
    const processingFee = this.configService.get<number>('ORDER_PROCESSING_FEE_PAISE') ?? 0;
    const totalAmount = itemsTotal + processingFee;

    const orderId = randomUUID();
    // Razorpay is told the total INCLUDING the fee — the gateway must
    // collect what the order says it costs, or the webhook's amount
    // reconciliation would reject its own order.
    const gatewayOrder = await this.razorpayService.createOrder(totalAmount, orderId);

    const created = await this.tenantPrisma.runInTenantContext(ctx, async (tx) => {
      const order = await tx.order.create({
        data: {
          id: orderId,
          companyId: ctx.companyId as string,
          userId: ctx.userId as string,
          items: items as unknown as Prisma.InputJsonValue,
          processingFee,
          totalAmount,
          paymentGatewayRef: gatewayOrder.gatewayRef,
          createdBy: ctx.userId,
        },
      });
      await tx.paymentAttempt.create({
        data: { orderId: order.id, gatewayRef: gatewayOrder.gatewayRef },
      });
      await tx.orderAuditLog.create({
        data: { orderId: order.id, companyId: order.companyId, eventType: 'order_created', performedBy: ctx.userId },
      });
      return order;
    });

    return { order: toOrderWithPaymentSessionResponse(created, this.cancellationWindowSeconds), created: true };
  }

  /**
   * specs/010-resume-pending-order-payment. Reuses the same order row — no
   * new order is ever inserted — and now also works from `payment_pending`
   * (a stuck/abandoned checkout, not just an outright `payment_failed`),
   * since "Resume Payment" and "Pay Again" are the same underlying action
   * (spec's own Assumption). The prior current `payment_attempts` row is
   * superseded (`is_current = false`) rather than reused: a late webhook for
   * THAT gateway ref must still be able to find its row and, per the
   * asymmetric reconciliation rule, a success on it is honored (money moved)
   * while a failure on it is a no-op (superseded, order may since be paid).
   */
  async retryPayment(ctx: TenantContext, orderId: string): Promise<OrderWithPaymentSessionResponse> {
    const order = await this.tenantPrisma.runInTenantContext(ctx, (tx) =>
      tx.order.findFirst({ where: { id: orderId, userId: ctx.userId as string, companyId: ctx.companyId as string } }),
    );
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.status !== 'payment_failed' && order.status !== 'payment_pending') {
      throw new ConflictException('Order is not in a resumable payment state');
    }

    const gatewayOrder = await this.razorpayService.createOrder(order.totalAmount, order.id);

    const updated = await this.tenantPrisma.runInTenantContext(ctx, async (tx) => {
      await tx.paymentAttempt.updateMany({
        where: { orderId: order.id, isCurrent: true },
        data: { isCurrent: false },
      });
      await tx.paymentAttempt.create({
        data: { orderId: order.id, gatewayRef: gatewayOrder.gatewayRef },
      });
      // Re-checked atomically here (not just the read at the top of this
      // method) — a concurrent webhook can move the order past
      // payment_failed/payment_pending between that initial read and this
      // update. Without this guard, Prisma finds zero matching rows and
      // throws an unhandled P2025 instead of a proper 409.
      let row;
      try {
        row = await tx.order.update({
          where: { id: order.id, status: { in: ['payment_failed', 'payment_pending'] } },
          data: {
            status: 'payment_pending',
            paymentStatus: 'pending',
            paymentGatewayRef: gatewayOrder.gatewayRef,
            updatedBy: ctx.userId,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          throw new ConflictException('Order is not in a resumable payment state');
        }
        throw error;
      }
      await tx.orderAuditLog.create({
        data: {
          orderId: row.id,
          companyId: row.companyId,
          eventType: 'payment_retry_initiated',
          performedBy: ctx.userId,
        },
      });
      return row;
    });

    return toOrderWithPaymentSessionResponse(updated, this.cancellationWindowSeconds);
  }
}
