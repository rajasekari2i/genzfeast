import React, { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { DrawerActions, useFocusEffect } from '@react-navigation/native';
import { Screen } from '../../components/Screen';
import { AdminPageHeader, AdminSearchBar } from '../../components/AdminPageHeader';
import { Icon } from '../../components/Icon';
import { EmptyState } from '../../components/EmptyState';
import { colors, radius, size } from '../../theme/tokens';
import { createTypedClient } from '../../api/client';
import { getTenantDisplayName } from '../../config/tenant';
import { formatRupees } from '../../theme/money';
import type { TenantAdminStaffStackParamList } from '../../navigation/TenantAdminStaffNavigator';
import type { paths } from '../../api/generated/005-staff-order-fulfilment-otp';

type Props = NativeStackScreenProps<TenantAdminStaffStackParamList, 'IncomingOrders'>;

const client = createTypedClient<paths>();

type OrderItem = { name: string; quantity: number; price: number };

type OrderSummary = {
  id: string;
  reference: string;
  item_count: number;
  /** What was ordered — now on the list, so the queue is readable without
      opening every order. */
  items: OrderItem[];
  total_amount: number;
  placed_at: string;
  status: 'order_placed' | 'order_ready';
};

/**
 * Strips everything that is not a letter or digit, and lower-cases.
 *
 * Staff type what they see on the diner's phone, which renders the
 * reference as "#B942D4A3" — so the "#" has to be ignored, as do stray
 * spaces and the case difference against a stored uppercase reference.
 * Applied to BOTH sides of the comparison so the two can never disagree
 * about formatting.
 */
function normaliseReference(value: string): string {
  return value.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/**
 * "2× Chicken Fried Rice · 1× Veg Noodles" — one scannable line.
 *
 * Caps at three dishes and appends "+N more" rather than letting a large
 * order grow the card without limit: the queue has to stay scannable, and
 * the full list is one tap away. Quantity leads because that is what the
 * kitchen counts.
 */
function toItemSummary(items: OrderItem[]): string {
  const named = items.filter((item) => item.name);
  if (named.length === 0) return '';
  const shown = named.slice(0, 3).map((item) => `${item.quantity}× ${item.name}`);
  const remaining = named.length - shown.length;
  return remaining > 0 ? `${shown.join(' · ')} +${remaining} more` : shown.join(' · ');
}

/**
 * The artboard's code tile is drawn around a 4-character code (`7Q2K`), but
 * `reference` is the order id's first 8 characters (api staff-orders.mapper
 * `toReference`) — and the diner's own screen shows all 8, so truncating
 * here would hand staff a shorter string than the one they are matching
 * against. Split into 4-character rows instead: two lines of 4 at the drawn
 * 18px/22 still measure 57px inside the 64px tile (10px `#GF` + 2 x 22),
 * so the geometry survives intact and the whole reference stays readable.
 *
 * Unsplit, 8 characters at 18px overflowed the tile horizontally AND
 * vertically — the wrapped text rendered outside the rounded square.
 */
function toCodeRows(reference: string): string[] {
  return reference.match(/.{1,4}/g) ?? [reference];
}

/** UI Design §5.6 — order id, item count, total, time placed, tap to open (specs/005). */
export function IncomingOrdersScreen({ navigation }: Props) {
  const canteen = getTenantDisplayName();
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /** The order whose "Ready" tap is in flight — disables just that row's button. */
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await client.GET('/tenant/staff/orders', {});
    if (error) {
      setErrorMessage('Could not load incoming orders.');
    } else {
      // `status` is optional on the wire; an order from an older API with no
      // status is treated as not-yet-ready, which is the safe default — it
      // shows the Ready control rather than silently offering handover.
      setOrders(
        (data ?? [])
          .filter((o) => Boolean(o.id && o.reference))
          .map((o) => ({ ...o, status: o.status ?? 'order_placed' })) as OrderSummary[],
      );
    }
    setLoading(false);
  }, []);

  /**
   * order_placed -> order_ready, which also pushes "Order Ready for Pickup!"
   * to the diner. Reloads rather than patching state locally: the row's
   * whole control set changes with the status, and the list is small.
   */
  async function handleMarkReady(order: OrderSummary) {
    setMarkingId(order.id);
    setErrorMessage(null);
    const { error } = await client.POST('/tenant/staff/orders/{orderId}/ready', {
      params: { path: { orderId: order.id } },
    });
    if (error) {
      setErrorMessage((error as { message?: string })?.message ?? 'Could not mark the order ready.');
    } else {
      await load();
    }
    setMarkingId(null);
  }

  // SC-001: reappear without a manual refresh beyond normal app use —
  // simplest implementation is reloading on focus (covers "opened this
  // screen again after a new order arrived"), rather than a persistent
  // poll/websocket, which this spec leaves as an implementation detail.
  //
  // useFocusEffect does both halves at once. The previous shape — load() in
  // the effect body AND a focus listener — fetched twice on open, since the
  // focus that follows mounting fired the listener on top of the direct
  // call.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  /* Filtered in memory rather than through the API: this endpoint returns
     the whole queue as a plain array (it is deliberately unpaginated), so
     the rows are already here and a round trip would only add latency to
     every keystroke. Same approach UserListScreen takes. */
  const query = normaliseReference(searchQuery);
  const visibleOrders = query
    ? orders.filter((order) => normaliseReference(order.reference).includes(query))
    : orders;

  return (
    <Screen
      surface="admin"
      title="Incoming Orders"
      specRef="UI Design §5.6"
      scroll={false}
      header={
        <AdminPageHeader
          title={'Incoming\norders'}
          /* Canteen only. The artboard draws "<canteen> · Staff", but a
             role is internal authorisation and is shown nowhere in the app
             now — which also settles who this screen belongs to, since
             Company Admin reaches it too. */
          meta={canteen ?? ''}
          /* A drawer ROOT — there is nothing to go back to, so the control is
             a hamburger, per the artboard. */
          onMenu={() => navigation.dispatch(DrawerActions.openDrawer())}
          action={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh orders"
              onPress={() => void load()}
              style={{
                width: size.touch,
                height: size.touch,
                borderRadius: size.touch / 2,
                backgroundColor: colors.navyTint,
              }}
              className="items-center justify-center active:opacity-70"
            >
              <Icon name="refresh" size={20} color={colors.surface} />
            </Pressable>
          }
          pill={
            orders.length > 0 ? (
              <View
                style={{ backgroundColor: colors.primary, borderRadius: radius.pill }}
                className="px-md py-xs"
              >
                <Text className="text-label-bold text-espresso">{orders.length} to hand over</Text>
              </View>
            ) : null
          }
        >
          {/* Shown whenever there is anything to search.
          
              This was once `> 1`, on the reasoning that a lone order is
              faster to read than to type. That was wrong: a canteen with
              one order in the queue saw no search box and could only
              conclude the feature had never been built. A control that
              hides itself is indistinguishable from a missing one, and the
              cost of showing it for a single order is one unused input.
          
              Still hidden at zero -- there is nothing to search, and the
              empty state is the clearer message. */}
          {orders.length > 0 ? (
            <AdminSearchBar>
              <TextInput
                style={{
                  height: size.field,
                  borderRadius: radius.xl,
                  backgroundColor: colors.surface,
                  paddingLeft: 44,
                  paddingRight: 16,
                  color: colors.espresso,
                }}
                className="text-body"
                placeholder="Search order number"
                placeholderTextColor={colors.textSecondary}
                autoCapitalize="characters"
                autoCorrect={false}
                value={searchQuery}
                onChangeText={setSearchQuery}
                accessibilityLabel="Search orders by order number"
              />
            </AdminSearchBar>
          ) : null}
        </AdminPageHeader>
      }
    >
      {errorMessage ? <Text className="text-body text-red-strong pb-sm">{errorMessage}</Text> : null}

      {loading ? (
        <ActivityIndicator />
      ) : orders.length === 0 ? (
        <EmptyState icon="🧾" title="No incoming orders" subtitle="New paid orders will show up here." />
      ) : visibleOrders.length === 0 ? (
        /* A search that matched nothing is NOT the same as an empty queue,
           and saying "no incoming orders" while orders are sitting right
           there would read as data loss. Names the query back so a typo is
           obvious. */
        <EmptyState
          icon="🔍"
          title={`No order matching "${searchQuery.trim()}"`}
          subtitle={`${orders.length} order${orders.length === 1 ? '' : 's'} in the queue. Check the number, or clear the search.`}
        />
      ) : (
        <FlatList
          className="flex-1"
          contentContainerStyle={{ gap: 10 }}
          data={visibleOrders}
          keyExtractor={(item) => item.id}
          renderItem={({ item: order }) => (
            /* Oldest first — first-in-first-served at the counter. The code
               tile leads the row because that is what staff match against the
               diner's screen; the reference used to be plain text. */
            /* Tappable in BOTH states now. It used to open only once ready,
               on the reasoning that the handover screen leads straight to a
               code entry that would be refused for an order still cooking.
               True of handover — but it also hid the item list during
               preparation, which is exactly when the kitchen needs it. The
               detail screen now adapts to the status instead, so the row
               can always open it. */
            <Pressable
              onPress={() => navigation.navigate('OrderFulfilment', { orderId: order.id })}
              accessibilityRole="button"
              style={{ borderRadius: radius['5xl'], borderWidth: 1, borderColor: colors.borderCard }}
              className="bg-surface p-md flex-row items-center gap-md active:opacity-80"
            >
              {/* overflow:hidden is a backstop, not the fix — toCodeRows keeps
                  the text inside the square. It guarantees a longer
                  reference can never spill over the tile's corners again. */}
              <View
                style={{
                  width: 64,
                  height: 64,
                  borderRadius: radius['2xl'],
                  backgroundColor: colors.espresso,
                  overflow: 'hidden',
                }}
                className="items-center justify-center"
              >
                <Text className="text-micro text-text-on-dark">#GF</Text>
                {toCodeRows(order.reference).map((row) => (
                  <Text key={row} className="text-subtitle-sm text-surface">
                    {row}
                  </Text>
                ))}
              </View>

              <View className="flex-1 gap-glyph">
                <Text className="text-body-bold text-text-primary" numberOfLines={1}>
                  {order.item_count} item{order.item_count === 1 ? '' : 's'}
                </Text>
                {/* The dishes themselves, directly on the card. Two lines
                    max so a big order cannot push the rest of the queue off
                    screen — the full list is one tap away. */}
                {toItemSummary(order.items) ? (
                  <Text className="text-label text-text-body" numberOfLines={2}>
                    {toItemSummary(order.items)}
                  </Text>
                ) : null}
                <View className="flex-row items-center gap-glyph">
                  <Icon name="clock" size={14} color={colors.textSecondary} />
                  {/* The artboard reads "Placed 12:42 PM" — the bare clock time
                      left it ambiguous whether this was placed-at or a
                      pickup deadline. */}
                  <Text className="text-label text-text-secondary">
                    Placed{' '}
                    {new Date(order.placed_at).toLocaleTimeString(undefined, {
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </Text>
                </View>
              </View>

              {/* The artboard's right column is total + chevron. While an
                  order is still being cooked the chevron is replaced by the
                  Ready control, which is the action staff actually want
                  there — the card itself is tappable in both states now, so
                  nothing is unreachable without it. Card height is
                  unchanged either way: the control is sized to the
                  chevron's own row. */}
              <View className="items-end gap-cell">
                <Text className="text-action text-text-primary">{formatRupees(order.total_amount)}</Text>
                {order.status === 'order_ready' ? (
                  <Icon name="chevronRight" size={18} color={colors.espresso} />
                ) : (
                  <Pressable
                    onPress={() => void handleMarkReady(order)}
                    disabled={markingId === order.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Mark order ${order.reference} ready for pickup`}
                    /* No explicit height: padding sizes it. The nearest size
                       token is `tile` (40), which would push the right
                       column past the 64px code tile and grow every card —
                       and there is no 32-ish token to reach for. Padded,
                       it lands near 26px, so the card's height still comes
                       from the tile exactly as drawn. */
                    style={{
                      borderRadius: radius.pill,
                      backgroundColor: colors.primary,
                      opacity: markingId === order.id ? 0.6 : 1,
                    }}
                    className="px-sm py-xs items-center justify-center active:opacity-70"
                  >
                    {markingId === order.id ? (
                      <ActivityIndicator size="small" color={colors.espresso} />
                    ) : (
                      <Text className="text-label-bold text-espresso">Ready</Text>
                    )}
                  </Pressable>
                )}
              </View>
            </Pressable>
          )}
        />
      )}
    </Screen>
  );
}
