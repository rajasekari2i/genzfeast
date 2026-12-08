import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import RazorpayCheckout from 'react-native-razorpay';
import { Screen } from '../../components/Screen';
import { Icon } from '../../components/Icon';
import { StatusBadge } from '../../components/StatusBadge';
import { colors, radius, size } from '../../theme/tokens';
import { tile } from '../../theme/accents';
import { OtpDisplay } from '../../components/OtpDisplay';
import { createTypedClient } from '../../api/client';
import { useCancelWindow } from '../../orders/useCancelWindow';
import { formatRupees } from '../../theme/money';
import { getRazorpayKeyId } from '../../config/tenant';
import type { StudentStackParamList } from '../../navigation/StudentNavigator';
import type { paths as OrderDetailPaths } from '../../api/generated/008-my-orders-history-upcoming';
import type { paths as CheckoutPaths } from '../../api/generated/006-student-browse-cart-checkout';

type Props = NativeStackScreenProps<StudentStackParamList, 'OrderDetail'>;

// 008 extends 006's OrderDetail with delivered_at (used for GET); 006 itself
// owns retry-payment (008's contract doesn't redefine it) — two typed
// clients, same base URL/auth, each scoped to the spec that actually owns
// the endpoint being called.
const orderDetailClient = createTypedClient<OrderDetailPaths>();
/** specs/006's own endpoints — retry-payment and cancel both live there. */
const checkoutClient = createTypedClient<CheckoutPaths>();

type OrderDetail = {
  id: string;
  /* Must list every status the server can actually return, or a branch
     for one of them reads as dead code and TypeScript rejects the
     comparison. `cancelled` and `payment_cancelled` were both missing. */
  status:
    | 'payment_pending'
    | 'order_placed'
    | 'order_ready'
    | 'payment_failed'
    | 'delivered'
    | 'cancelled'
    | 'payment_cancelled';
  total_amount: number;
  placed_at: string | null;
  items: { name: string; price: number; quantity: number; line_total: number }[];
  /** What was charged on THIS order — not current config, which may since have changed. */
  processing_fee: number;
  otp: string | null;
  /** specs/008 FR-008 — present only once status = delivered. */
  delivered_at: string | null;
  /** Absolute instant the diner's cancel window shuts; null if never cancellable. */
  cancellable_until: string | null;
};

const POLL_INTERVAL_MS = 3000;

/**
 * UI Design §4.14 — status-specific content, shared across specs 006/008/010
 * per this screen's own original doc comment: `order_placed` → "Order Placed
 * Successfully" + pickup OTP (FR-013); `payment_failed` → "Payment Failed" +
 * Pay Again (FR-014/FR-015); `payment_pending` → polls until the webhook
 * resolves it, since confirmation is async and never driven by the client
 * redirect alone (FR-011); `delivered` → no OTP (FR-013).
 *
 * `order_ready` shares `order_placed`'s hero: the code has to be on screen
 * the moment the diner walks to the counter, and that is exactly when this
 * status is set. Only the wording changes — "Order placed!" becomes "Order
 * ready!", since by then the push has already told them so.
 */
export function OrderDetailScreen({ route, navigation }: Props) {
  const { orderId } = route.params;
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // Declared with the other hooks, above this screen's early returns —
  // `order` is null on the first render and the hook must still run.
  const canCancel = useCancelWindow(order?.cancellable_until);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  /**
   * "Back to home", which has to handle TWO different places this screen can
   * be showing from, because `Home` is both a DRAWER screen and a route
   * inside this stack:
   *
   *   Drawer "Home"  -> [Home, Cart] -> checkout replaces -> [Home, OrderDetail]
   *   Drawer "Cart"/"My Orders" -> [Cart|MyOrders, OrderDetail]
   *
   * The first is the normal checkout path: HomeScreen's cart bar navigates
   * to `Cart` WITHIN its own stack, so the drawer never leaves "Home". Asking
   * the drawer to navigate to "Home" from there is a no-op — it is already
   * focused — and the nested stack keeps rendering OrderDetail, which is why
   * the button looked dead. Unwinding this stack is what actually moves.
   *
   * The drawer navigate still matters for the second case, where the drawer
   * really is parked on another entry; popToTop then just tidies the stack
   * left behind it.
   */
  const goHome = useCallback(() => {
    navigation.getParent()?.navigate('Home' as never);
    navigation.popToTop();
  }, [navigation]);

  /**
   * Tracked in a ref, not state, because `load` is also the 5s poll below:
   * a poll that fails over an already-rendered order must be ignored, not
   * allowed to replace the order with an error screen. Keeping it out of
   * state also keeps `load` out of the poll effect's dependency churn.
   */
  const hasOrderRef = useRef(false);
  /** 'missing' only for a real 404 — see the note on the render branch. */
  const [loadOutcome, setLoadOutcome] = useState<'ok' | 'missing' | 'failed'>('ok');

  const load = useCallback(async () => {
    try {
      const { data, error, response } = await orderDetailClient.GET('/student/orders/{orderId}', {
        params: { path: { orderId } },
      });
      if (error || !data) {
        // A 404 is the server's deliberate answer for a foreign or
        // nonexistent order (it never returns 403, so cross-student access
        // reveals nothing). Anything else is a failure to load an order
        // that may well exist.
        if (!hasOrderRef.current) {
          setLoadOutcome(response?.status === 404 ? 'missing' : 'failed');
        }
        return;
      }
      hasOrderRef.current = true;
      setLoadOutcome('ok');
      setOrder(data as OrderDetail);
    } catch {
      if (!hasOrderRef.current) {
        setLoadOutcome('failed');
      }
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (order?.status !== 'payment_pending') return;
    const interval = setInterval(load, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [order?.status, load]);

  /**
   * specs/010-resume-pending-order-payment. Same underlying action as "Pay
   * Again" on `payment_failed` (spec's own Assumption) — the backend's
   * retry-payment endpoint now accepts both states. Used for a stuck/
   * abandoned `payment_pending` checkout (e.g. the student backed out of
   * Razorpay checkout, or a webhook is simply slow) as well as an outright
   * failure.
   */
  async function confirmCancel() {
    Alert.alert(
      'Cancel this order?',
      'This cannot be undone. If you have already paid, a refund has to be arranged with the canteen.',
      [
        { text: 'Keep order', style: 'cancel' },
        { text: 'Cancel order', style: 'destructive', onPress: () => cancelOrder() },
      ],
    );
  }

  async function cancelOrder() {
    setCancelling(true);
    setErrorMessage(null);
    try {
      const { error } = await checkoutClient.POST('/student/orders/{orderId}/cancel', {
        params: { path: { orderId } },
      });
      if (error) {
        // Shown as-is: the server's 409 text names the window the
        // deployment actually configured, which nothing here knows.
        setErrorMessage((error as { message?: string })?.message ?? 'Could not cancel this order.');
      }
      // Reloaded either way. On success the status becomes `cancelled`; on
      // a refusal the window has probably just shut, and the reload is
      // what removes the control so it cannot be pressed again.
      await load();
    } catch {
      setErrorMessage('Could not reach the server. Please check your connection and try again.');
    } finally {
      setCancelling(false);
    }
  }

  async function handlePayAgain() {
    setRetrying(true);
    setErrorMessage(null);
    try {
      const { data, error } = await checkoutClient.POST('/student/orders/{orderId}/retry-payment', {
        params: { path: { orderId } },
      });
      if (error || !data) {
        setErrorMessage((error as { message?: string })?.message ?? 'Could not start a new payment attempt.');
        return;
      }

      const gatewayRef = data.payment_session?.gateway_ref;
      const keyId = getRazorpayKeyId();
      if (gatewayRef && keyId) {
        try {
          await RazorpayCheckout.open({
            key: keyId,
            amount: data.total_amount ?? order?.total_amount ?? 0,
            currency: 'INR',
            order_id: gatewayRef,
            name: 'GenzFeast',
            description: 'Canteen order',
          });
        } catch (checkoutError) {
          // Same reasoning as CartScreen: the webhook still decides the
          // real outcome, but a dismissal produces no webhook at all, so
          // report it or this order stays payment_pending forever. The
          // SDK's code/description ride along as diagnostics — see
          // CartScreen for why they are recorded but not interpreted.
          const gatewayError = checkoutError as { code?: unknown; description?: unknown } | undefined;
          const code = typeof gatewayError?.code === 'number' ? gatewayError.code : undefined;
          const description =
            typeof gatewayError?.description === 'string' ? gatewayError.description.slice(0, 500) : undefined;
          console.warn('[checkout] Razorpay sheet closed (pay again)', { code, description });
          await checkoutClient
            .POST('/student/orders/{orderId}/payment-cancelled', {
              params: { path: { orderId } },
              body: {
                ...(code !== undefined ? { gateway_error_code: code } : {}),
                ...(description ? { gateway_error_description: description } : {}),
              },
            })
            .catch(() => undefined);
          await load();
        }
      }
      await load();
    } finally {
      setRetrying(false);
    }
  }

  if (loading) {
    return <Screen title="Order Detail" specRef="UI Design §4.14" />;
  }

  // "Order not found." used to be shown for ANY failed load, telling a
  // diner their paid-for order no longer exists because a request timed
  // out. It is now reserved for the 404 that actually means it.
  if (!order) {
    return (
      <Screen title="Order Detail" specRef="UI Design §4.14">
        {loadOutcome === 'missing' ? (
          <Text className="text-body text-red-strong">Order not found.</Text>
        ) : (
          <View className="gap-xs items-center p-md">
            <Text className="text-body text-red-strong">Could not load this order.</Text>
            <Pressable onPress={load} accessibilityRole="button" className="min-h-touch justify-center">
              <Text className="text-label-lg text-link">Retry</Text>
            </Pressable>
          </View>
        )}
      </Screen>
    );
  }

  const reference = `#${order.id.slice(0, 8).toUpperCase()}`;
  const when = order.placed_at
    ? new Date(order.placed_at).toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null;

  const itemsCard = (
    <View
      style={{ borderRadius: radius['5xl'], borderWidth: 1, borderColor: colors.border }}
      className="bg-surface p-md gap-sm"
    >
      {order.items.map((item, index) => (
        <View key={index} className="flex-row items-center gap-sm">
          <View
            style={{ width: 32, height: 32, borderRadius: radius.sm, backgroundColor: colors.disabledFill }}
            className="items-center justify-center"
          >
            <Text className="text-label-bold text-text-primary">{item.quantity}×</Text>
          </View>
          <View className="flex-1">
            <Text className="text-body text-text-primary">{item.name}</Text>
            <Text className="text-caption text-text-secondary">{formatRupees(item.price)} each</Text>
          </View>
          <Text className="text-body-bold text-text-primary">{formatRupees(item.line_total)}</Text>
        </View>
      ))}
      <View style={{ height: 1, backgroundColor: colors.border }} />
      <View className="flex-row justify-between">
        <Text className="text-label text-text-body">Fulfilment</Text>
        <Text className="text-label-bold text-text-primary">Canteen Pickup</Text>
      </View>
      {/* Same stored-fee rule as the placed-order card above. */}
      {order.processing_fee > 0 ? (
        <View className="flex-row justify-between">
          <Text className="text-label text-text-body">Processing fee</Text>
          <Text className="text-label text-text-body">{formatRupees(order.processing_fee)}</Text>
        </View>
      ) : null}
      <View className="flex-row items-baseline justify-between">
        <Text className="text-label-lg text-text-body">Total amount</Text>
        <Text className="text-display-xs text-text-primary">{formatRupees(order.total_amount)}</Text>
      </View>
    </View>
  );

  // Section 08 — a just-placed order. Whole screen on brand, the pickup code
  // as the hero, then a compact summary and "Back to home".
  const isReady = order.status === 'order_ready';
  if (order.status === 'order_placed' || isReady) {
    return (
      <Screen title="Order placed" surface="brand" scroll={false}>
        <View className="flex-1 gap-md">
          <View
            style={{
              width: 64,
              height: 64,
              borderRadius: radius['4xl'],
              backgroundColor: colors.espresso,
              transform: [{ rotate: '-6deg' }],
            }}
            className="items-center justify-center"
          >
            <Icon name="check" size={32} color={colors.accent} />
          </View>
          <View className="gap-xs">
            <Text className="text-hero-lg text-espresso">
              Order{'\n'}
              {isReady ? 'ready!' : 'placed!'}
            </Text>
            <Text className="text-body-lg text-espresso">
              {isReady
                ? "It's on the counter. Show your code to collect it."
                : "Payment received. We'll tell you when it's ready."}
            </Text>
          </View>

          {order.otp ? (
            <OtpDisplay code={order.otp} footer="Also in My Orders until it's delivered." />
          ) : null}

          <View
            style={{ borderRadius: radius['5xl'], backgroundColor: colors.surface }}
            className="p-md gap-sm"
          >
            <View className="flex-row items-center justify-between">
              <Text className="text-label text-text-body">Order {reference}</Text>
              <StatusBadge status={isReady ? 'order_ready' : 'order_placed'} />
            </View>
            {order.items.map((item, index) => (
              <View key={index} className="flex-row justify-between">
                <Text className="text-label text-text-primary">
                  {item.quantity} × {item.name}
                </Text>
                <Text className="text-label text-text-body">{formatRupees(item.line_total)}</Text>
              </View>
            ))}
            {/* Reads the order's OWN stored fee, so a receipt keeps showing
                what was charged even after the configured fee changes. */}
            {order.processing_fee > 0 ? (
              <View className="flex-row justify-between">
                <Text className="text-label text-text-body">Processing fee</Text>
                <Text className="text-label text-text-body">{formatRupees(order.processing_fee)}</Text>
              </View>
            ) : null}
            <View style={{ height: 1, backgroundColor: colors.border }} />
            <View className="flex-row justify-between">
              <Text className="text-body-bold text-text-primary">Total</Text>
              <Text className="text-body-bold text-text-primary">{formatRupees(order.total_amount)}</Text>
            </View>
          </View>

          <Pressable
            onPress={goHome}
            accessibilityRole="button"
            style={{ height: 56, backgroundColor: colors.espresso, borderRadius: radius.pill }}
            className="mt-auto items-center justify-center"
          >
            <Text className="text-price text-surface">Back to home</Text>
          </Pressable>
        </View>
      </Screen>
    );
  }

  // Sections 10 and the pending/delivered states — cream ground, a header row
  // with the reference, time and status badge, then status-specific content.
  return (
    <Screen title="Order Detail" subtitle={reference} scroll={false}>
      <View className="flex-1 gap-md">
        <View className="flex-row items-center gap-sm">
          <Pressable
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{ borderWidth: 1, borderColor: colors.borderSoft }}
            className="w-touch h-touch rounded-pill bg-surface items-center justify-center"
          >
            <Icon name="chevronLeft" size={20} color={colors.espresso} />
          </Pressable>
          <View className="flex-1">
            <Text className="text-title-sm text-text-primary">{reference}</Text>
            {when ? <Text className="text-caption text-text-secondary">{when}</Text> : null}
          </View>
          <StatusBadge status={order.status} />
        </View>

        {order.status === 'payment_failed' ? (
          <View
            style={{ borderRadius: radius['5xl'], backgroundColor: tile('red').backgroundColor }}
            className="flex-row gap-sm p-md"
          >
            <View
              style={{ width: size.touch, height: size.touch, borderRadius: radius.lg, backgroundColor: colors.danger }}
              className="items-center justify-center"
            >
              <Icon name="close" size={20} color={colors.surface} />
            </View>
            <View className="flex-1 gap-glyph">
              <Text className="text-body-bold" style={{ color: tile('red').color }}>
                Payment didn't go through
              </Text>
              <Text className="text-label" style={{ color: tile('red').color }}>
                Your order is saved. Pay again to complete this same order — no duplicate is created.
              </Text>
            </View>
          </View>
        ) : null}

        {order.status === 'payment_cancelled' ? (
          <View
            style={{ borderRadius: radius['5xl'], backgroundColor: tile('neutral').backgroundColor }}
            className="flex-row gap-sm p-md"
          >
            <View
              style={{ width: size.touch, height: size.touch, borderRadius: radius.lg, backgroundColor: colors.espresso }}
              className="items-center justify-center"
            >
              <Icon name="close" size={20} color={colors.surface} />
            </View>
            <View className="flex-1 gap-glyph">
              <Text className="text-body-bold" style={{ color: tile('neutral').color }}>
                Payment cancelled
              </Text>
              {/* Says plainly that no money moved. `payment_cancelled` is
                  reached by closing the payment sheet, so nothing was ever
                  charged — unlike `cancelled`, which can follow a payment
                  that did go through. */}
              <Text className="text-label" style={{ color: tile('neutral').color }}>
                Nothing was charged. Place the order again whenever you're ready.
              </Text>
            </View>
          </View>
        ) : null}

        {itemsCard}

        {order.status === 'payment_pending' ? (
          <View className="items-center gap-xs">
            <ActivityIndicator />
            <Text className="text-label text-text-secondary text-center">
              Confirming your payment… if it didn't go through, resume it below.
            </Text>
          </View>
        ) : null}

        {order.status === 'delivered' && order.delivered_at ? (
          <Text className="text-label text-text-secondary text-center">
            Picked up on {new Date(order.delivered_at).toLocaleString()}
          </Text>
        ) : null}

        {errorMessage ? <Text className="text-body text-red-strong">{errorMessage}</Text> : null}

        {/* Shown only while the server says the window is still open, and
            it removes itself the moment it shuts — so the control is never
            offered for a call that would be refused. A secondary,
            outlined treatment: cancelling is allowed, but it is not what
            this screen is for. */}
        {canCancel ? (
          <Pressable
            onPress={confirmCancel}
            disabled={cancelling}
            accessibilityRole="button"
            accessibilityLabel="Cancel this order"
            accessibilityState={{ disabled: cancelling }}
            style={{
              height: 48,
              borderWidth: 1.5,
              borderColor: colors.border,
              borderRadius: radius.pill,
              opacity: cancelling ? 0.6 : 1,
            }}
            className="flex-row items-center justify-center gap-xs"
          >
            {cancelling ? (
              <ActivityIndicator size="small" color={colors.espresso} />
            ) : (
              <Icon name="close" size={16} color={colors.espresso} />
            )}
            <Text className="text-label-lg text-text-body">Cancel order</Text>
          </Pressable>
        ) : null}

        {/* The action area is now unconditional. It used to render only for
            payment_failed/payment_pending, which left every TERMINAL status
            — payment_cancelled, cancelled, delivered — on a screen with no
            way forward at all. That is reached by cancelling the payment
            sheet, since the Cart replaces itself with this screen, so the
            diner landed somewhere with nothing to press. Only the primary
            button is conditional; "Back to home" always shows. */}
        <View className="mt-auto gap-sm">
          {order.status === 'payment_failed' || order.status === 'payment_pending' ? (
            <Pressable
              onPress={handlePayAgain}
              disabled={retrying}
              accessibilityRole="button"
              style={{ height: 56, backgroundColor: colors.primary, borderRadius: radius.pill, opacity: retrying ? 0.6 : 1 }}
              className="items-center justify-center"
            >
              <Text className="text-price text-espresso">
                {order.status === 'payment_failed' ? 'Pay again' : 'Resume payment'} · {formatRupees(order.total_amount)}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={goHome}
            accessibilityRole="button"
            style={{ height: 56, borderWidth: 1.5, borderColor: colors.espresso, borderRadius: radius.pill }}
            className="items-center justify-center"
          >
            <Text className="text-price text-text-primary">Back to home</Text>
          </Pressable>
        </View>
      </View>
    </Screen>
  );
}
