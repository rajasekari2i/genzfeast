import type { Order } from '@prisma/client';

/** The frozen shape stored in `orders.items` (data-model.md §1) — set once, at placement, never re-derived. */
export interface OrderItemSnapshot {
  product_id: string;
  name: string;
  price: number;
  quantity: number;
  line_total: number;
}

/** Wire shape of contracts/openapi.yaml's ProductForBrowsing schema. */
export interface ProductForBrowsingResponse {
  id: string;
  name: string;
  description: string;
  image_url: string | null;
  price: number;
  is_veg: boolean;
  is_soldout: boolean;
}

/**
 * Which statuses a diner may still cancel from. order_ready and delivered
 * are absent deliberately: by then the food exists, and in the order_ready
 * case staff have already been told to put it on the counter. The same
 * list is enforced independently by the `student_cancel_own_orders` RLS
 * policy (migration 20261205000000).
 */
export const CANCELLABLE_STATUSES = ['payment_pending', 'payment_failed', 'order_placed'];
// `payment_cancelled` is absent on purpose, as are `delivered` and
// `cancelled`: all three are terminal. An abandoned checkout is already
// closed, so there is nothing left for the diner to cancel, and the
// one-unresolved-order index no longer counts it — they simply order again.

/**
 * The deadline, or null when this order can never be cancelled. Returning
 * an absolute instant rather than a remaining-seconds number is what keeps
 * the rule in one place: the client renders its control while this is in
 * the future, and does not reimplement the window, read the config, or
 * trust its own clock against the server's.
 */
function toCancellableUntil(order: Order, windowSeconds: number): string | null {
  if (windowSeconds <= 0 || !CANCELLABLE_STATUSES.includes(order.status)) {
    return null;
  }
  return new Date(order.createdAt.getTime() + windowSeconds * 1000).toISOString();
}

/** Wire shape of contracts/openapi.yaml's Order schema (list view). */
export interface OrderResponse {
  id: string;
  status: string;
  total_amount: number;
  placed_at: string;
  /**
   * When the diner's own cancel window closes, or null if this order is
   * not cancellable at all. Past this instant the server refuses to
   * cancel, so a client showing the control past it is showing a button
   * that cannot work.
   */
  cancellable_until: string | null;
}

/** Wire shape of contracts/openapi.yaml's OrderDetail schema (specs/006, extended by specs/008 research.md §3). */
export interface OrderDetailResponse extends OrderResponse {
  items: OrderItemSnapshot[];
  /**
   * The flat handling charge actually applied to THIS order, in paise —
   * read from the stored column, never re-derived from current config,
   * which may have changed since the order was placed.
   *
   * `total_amount` = sum of the items' line_total + this. Sent even when
   * zero, so the client can render the breakdown without guessing whether
   * a missing field means "no fee" or "old API".
   */
  processing_fee: number;
  /** Sum of the items' line_total, i.e. total_amount minus processing_fee. Convenience for the receipt. */
  items_total: number;
  fulfilment_type: string;
  /**
   * Present while the order is live and uncollected — order_placed OR
   * order_ready (FR-013 in specs/006); null once delivered.
   *
   * order_ready is load-bearing here: the diner reads this code at the
   * counter, and that happens precisely AFTER staff mark the order ready.
   * Checking for order_placed alone would blank the code at the exact
   * moment it is needed.
   */
  otp: string | null;
  /** specs/008 FR-008 — present only once status = delivered (written by specs/005's fulfilment flow); null otherwise. */
  delivered_at: string | null;
}

/** Wire shape of contracts/openapi.yaml's OrderWithPaymentSession schema. */
export interface OrderWithPaymentSessionResponse extends OrderResponse {
  payment_session: {
    gateway_ref: string | null;
  };
}

function toOrderItems(items: unknown): OrderItemSnapshot[] {
  if (!Array.isArray(items)) {
    return [];
  }
  return items.filter(
    (item): item is OrderItemSnapshot =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as OrderItemSnapshot).product_id === 'string' &&
      typeof (item as OrderItemSnapshot).name === 'string' &&
      typeof (item as OrderItemSnapshot).price === 'number' &&
      typeof (item as OrderItemSnapshot).quantity === 'number' &&
      typeof (item as OrderItemSnapshot).line_total === 'number',
  );
}

export function toOrderResponse(order: Order, cancellationWindowSeconds: number): OrderResponse {
  return {
    id: order.id,
    status: order.status,
    total_amount: order.totalAmount,
    placed_at: order.createdAt.toISOString(),
    cancellable_until: toCancellableUntil(order, cancellationWindowSeconds),
  };
}

export function toOrderDetailResponse(order: Order, cancellationWindowSeconds: number): OrderDetailResponse {
  return {
    ...toOrderResponse(order, cancellationWindowSeconds),
    items: toOrderItems(order.items),
    processing_fee: order.processingFee,
    items_total: order.totalAmount - order.processingFee,
    fulfilment_type: order.fulfilmentType,
    otp: order.status === 'order_placed' || order.status === 'order_ready' ? order.otp : null,
    delivered_at: order.status === 'delivered' ? (order.deliveredAt?.toISOString() ?? null) : null,
  };
}

export function toOrderWithPaymentSessionResponse(
  order: Order,
  cancellationWindowSeconds: number,
): OrderWithPaymentSessionResponse {
  return {
    ...toOrderResponse(order, cancellationWindowSeconds),
    payment_session: { gateway_ref: order.paymentGatewayRef },
  };
}
