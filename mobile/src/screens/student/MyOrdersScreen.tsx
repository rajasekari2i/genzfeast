import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { DrawerActions, useFocusEffect } from '@react-navigation/native';
import { Screen } from '../../components/Screen';
import { Icon } from '../../components/Icon';
import { EmptyState } from '../../components/EmptyState';
import { StatusBadge } from '../../components/StatusBadge';
import { createTypedClient } from '../../api/client';
import { formatRupees } from '../../theme/money';
import { colors, radius } from '../../theme/tokens';
import type { OrderStatus } from '../../theme/statusColors';
import type { StudentStackParamList } from '../../navigation/StudentNavigator';
import type { paths } from '../../api/generated/008-my-orders-history-upcoming';
import type { paths as CheckoutPaths } from '../../api/generated/006-student-browse-cart-checkout';

type Props = NativeStackScreenProps<StudentStackParamList, 'MyOrders'>;

const client = createTypedClient<paths>();
/** Cancellation is specs/006's own endpoint, not 008's — same base URL,
    separate generated path map. */
const cancelClient = createTypedClient<CheckoutPaths>();

import { useCancelWindow } from '../../orders/useCancelWindow';

type Order = {
  id: string;
  status: OrderStatus;
  total_amount: number;
  placed_at: string;
  /** Absolute instant the diner's cancel window shuts; null if never cancellable. */
  cancellable_until: string | null;
};
type OrdersView = 'upcoming' | 'history';

/**
 * UI Design §4.13 — Upcoming / History tabs (specs/008), both backed by the
 * same `GET /student/orders?view=...` (specs/006's endpoint, extended —
 * research.md §1: one endpoint filtered by a query param, not two routes).
 * Both views sort most-recently-placed-first, already the server's default.
 */
/** Compact order time — "Today, 1:43 PM" / "10 Nov, 1:43 PM", never a full
 * locale string with seconds and a 4-digit year (which overflowed the card
 * header and shoved the status badge off-screen). */
function formatOrderTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
  const yest = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === yest.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
}

/**
 * One order row. Split out of the list's `.map` purely so each row can hold
 * its own cancel-window timer — `useCancelWindow` is a hook, and a hook
 * cannot be called from inside a map callback.
 */
function OrderRow({
  order,
  onOpen,
  onCancel,
  cancelling,
}: {
  order: Order;
  onOpen: () => void;
  onCancel: () => void;
  cancelling: boolean;
}) {
  // A placed order is the one the diner is actively waiting on, so the
  // artboard gives it the dark treatment and leaves the rest on white.
  // `order_ready` qualifies even more strongly — the food is on the
  // counter — so it keeps the same treatment rather than dropping to a
  // plain white row.
  const awaiting = order.status === 'order_placed' || order.status === 'order_ready';
  const resumable = order.status === 'payment_pending' || order.status === 'payment_failed';
  const canCancel = useCancelWindow(order.cancellable_until);

  return (
    <Pressable
      onPress={onOpen}
      accessibilityRole="button"
      style={{
        backgroundColor: awaiting ? colors.espresso : colors.surface,
        borderRadius: radius['5xl'],
        borderWidth: awaiting ? 0 : 1,
        borderColor: colors.border,
      }}
      className="p-md gap-sm active:opacity-80"
    >
      <View className="flex-row items-center gap-sm">
        {/* flex-1 + ellipsis so a long reference/time never pushes the
            status badge off the right edge; the badge keeps its natural
            width. */}
        <Text
          className={`flex-1 text-label ${awaiting ? 'text-text-on-dark' : 'text-text-body'}`}
          numberOfLines={1}
        >
          #{order.id.slice(0, 8).toUpperCase()} · {formatOrderTime(order.placed_at)}
        </Text>
        <StatusBadge status={order.status} />
      </View>

      <View className="flex-row items-center justify-between">
        <Text className={`text-subtitle ${awaiting ? 'text-surface' : 'text-text-primary'}`}>
          {formatRupees(order.total_amount)}
        </Text>
        <View className="flex-row items-center gap-sm">
          {resumable ? <Text className="text-body-bold text-link">Resume payment →</Text> : null}
          {/* Only while the server says the window is still open. It
              disappears on its own the moment it shuts, so the control is
              never offered for a call that would be refused. */}
          {canCancel ? (
            /* A quiet text action, not a bordered pill.
            
               The pill it replaces was the same height and nearly the same
               width as the price beside it, so the eye had nowhere to
               land — and it used a different visual language from
               "Resume payment →" sitting on this very row. Cancelling is
               the rare path, and this card is itself tappable, so the one
               heavy-looking control inside it should not be the one nobody
               usually wants.
            
               Underlined rather than merely coloured: without a box, the
               underline is what still reads as "you can press this".
               Deliberately NOT red — cancelling inside the allowed window
               is normal and permitted, not a warning (same reasoning as
               the `cancelled` status badge).
            
               The box is gone visually but NOT as a target: min-h-touch
               plus hitSlop keep the full 44px. */
            <Pressable
              onPress={onCancel}
              disabled={cancelling}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={`Cancel order ${order.id.slice(0, 8).toUpperCase()}`}
              accessibilityState={{ disabled: cancelling }}
              className="min-h-touch justify-center active:opacity-60"
            >
              <Text
                style={{ textDecorationLine: 'underline', opacity: cancelling ? 0.6 : 1 }}
                className={`text-label ${awaiting ? 'text-text-on-dark' : 'text-text-secondary'}`}
              >
                {/* Swapping the label rather than showing a spinner keeps
                    the row from reflowing mid-tap. */}
                {cancelling ? 'Cancelling…' : 'Cancel order'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

export function MyOrdersScreen({ navigation }: Props) {
  const [view, setView] = useState<OrdersView>('upcoming');
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /** The order whose cancel call is in flight — disables just that row. */
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  /**
   * A refused cancellation, shown ABOVE the list. Deliberately not
   * `errorMessage`: that one means "the list itself failed to load" and
   * replaces the list with a Retry. A 409 saying the window has closed
   * must leave the orders on screen — it is about one row, and hiding
   * everything to report it would be its own bug.
   */
  const [cancelMessage, setCancelMessage] = useState<string | null>(null);

  const load = useCallback(async (currentView: OrdersView) => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const { data, error } = await client.GET('/student/orders', { params: { query: { view: currentView } } });
      if (error || !data) {
        // Previously swallowed: a failed request left `orders` empty and
        // rendered the same "No upcoming orders" as a diner who genuinely
        // has none.
        setErrorMessage('Could not load your orders.');
        return;
      }
      setOrders(data.filter((o): o is Order => Boolean(o.id && o.status)) as Order[]);
    } catch {
      setErrorMessage('Could not reach the server. Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Cancellation is irreversible and there is no automated refund, so it
   * asks first — the destructive-action convention UserListScreen's own
   * delete already follows.
   */
  function confirmCancel(order: Order) {
    Alert.alert(
      'Cancel this order?',
      'This cannot be undone. If you have already paid, a refund has to be arranged with the canteen.',
      [
        { text: 'Keep order', style: 'cancel' },
        { text: 'Cancel order', style: 'destructive', onPress: () => cancelOrder(order) },
      ],
    );
  }

  async function cancelOrder(order: Order) {
    setCancellingId(order.id);
    setCancelMessage(null);
    try {
      const { error } = await cancelClient.POST('/student/orders/{orderId}/cancel', {
        params: { path: { orderId: order.id } },
      });
      if (error) {
        // The server's 409 text is written to be shown as-is — it is what
        // says "only within 5 minutes", using the window the deployment
        // actually configured rather than a number hard-coded here.
        setCancelMessage((error as { message?: string })?.message ?? 'Could not cancel this order.');
        // The window may have shut while the dialog was open, in which
        // case the row is now stale — reload so the control disappears
        // instead of inviting a second refusal.
        await load(view);
        return;
      }
      // Reload rather than patching locally: a cancelled order leaves the
      // Upcoming view entirely, and its row must go with it.
      await load(view);
    } catch {
      setCancelMessage('Could not reach the server. Please check your connection and try again.');
    } finally {
      setCancellingId(null);
    }
  }

  /**
   * Re-runs whenever `view` changes, which is the fix: tapping History used
   * to only re-subscribe a focus listener, never fetch. Nothing refires
   * `focus` on an already-focused screen, so `orders` kept whatever the
   * one load at open had put there — the Upcoming result — and History
   * rendered it, or rendered Upcoming's empty state when the diner's orders
   * were all delivered. Both tabs then look broken from the diner's side.
   *
   * useFocusEffect rather than addListener('focus') so the callback also
   * runs immediately when the screen is already focused; a listener added
   * in an effect is never called for a focus that already happened. This is
   * the convention the other list screens here already follow.
   */
  useFocusEffect(
    useCallback(() => {
      load(view);
    }, [load, view]),
  );

  return (
    <Screen title="My Orders" scroll={false}>
      <View className="flex-1 gap-md">
        <View className="flex-row items-center gap-sm">
          <Pressable
            onPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.getParent()?.dispatch(DrawerActions.openDrawer()))}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{ borderWidth: 1, borderColor: colors.borderSoft }}
            className="w-touch h-touch rounded-pill bg-surface items-center justify-center"
          >
            <Icon name="chevronLeft" size={20} color={colors.espresso} />
          </Pressable>
          <Text className="flex-1 text-title text-text-primary">My orders</Text>
        </View>

        {/* Segmented control — the artboard's pill-in-a-trough, not two
            loose chips. The count sits on the active tab. */}
        <View style={{ backgroundColor: colors.borderSoft }} className="flex-row rounded-pill p-xs">
          {(['upcoming', 'history'] as const).map((tab) => {
            const active = view === tab;
            return (
              <Pressable
                key={tab}
                onPress={() => setView(tab)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={{ backgroundColor: active ? colors.espresso : 'transparent' }}
                className="flex-1 h-touch rounded-pill items-center justify-center"
              >
                <Text className={active ? 'text-body-bold text-surface' : 'text-body text-text-body'}>
                  {tab === 'upcoming' ? 'Upcoming' : 'History'}
                  {active && orders.length > 0 ? ` · ${orders.length}` : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {cancelMessage ? (
          <View
            style={{ borderWidth: 1, borderColor: colors.borderSoft }}
            className="flex-row items-center gap-sm p-md rounded-5xl"
          >
            <Text className="flex-1 text-body text-red-strong">{cancelMessage}</Text>
            <Pressable
              onPress={() => setCancelMessage(null)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Dismiss"
              className="min-h-touch justify-center"
            >
              <Icon name="close" size={16} color={colors.espresso} />
            </Pressable>
          </View>
        ) : null}

        {loading ? (
          <ActivityIndicator />
        ) : errorMessage ? (
          <View className="gap-xs items-center p-md">
            <Text className="text-body text-red-strong">{errorMessage}</Text>
            <Pressable
              onPress={() => load(view)}
              accessibilityRole="button"
              className="min-h-touch justify-center"
            >
              <Text className="text-label-lg text-link">Retry</Text>
            </Pressable>
          </View>
        ) : orders.length === 0 ? (
          <EmptyState
            icon="🧾"
            title={view === 'upcoming' ? 'No upcoming orders' : 'No past orders'}
            subtitle={
              view === 'upcoming'
                ? "Orders you're waiting on will show up here."
                : 'Delivered and failed-payment orders will show up here.'
            }
          />
        ) : (
          <View className="gap-sm">
            {orders.map((order) => (
              <OrderRow
                key={order.id}
                order={order}
                onOpen={() => navigation.navigate('OrderDetail', { orderId: order.id })}
                onCancel={() => confirmCancel(order)}
                cancelling={cancellingId === order.id}
              />
            ))}
          </View>
        )}

        {/* The artboard shows each card's item list and, for a placed order,
            the pickup code inline. GET /student/orders returns only
            {id, status, total_amount, placed_at} — items and otp are on the
            DETAIL endpoint. Rendering them here would mean one extra request
            per row, which FR-032 forbids, so the card stops at the total and
            the detail screen carries the rest. */}
        {!loading && orders.length > 0 && view === 'upcoming' ? (
          <View
            style={{ borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.borderDashed }}
            className="items-center gap-xs p-md rounded-5xl"
          >
            <Text className="text-label-lg text-text-body">Delivered and failed orders live in History</Text>
            <Text className="text-caption text-text-secondary">Most recent first</Text>
          </View>
        ) : null}
      </View>
    </Screen>
  );
}
