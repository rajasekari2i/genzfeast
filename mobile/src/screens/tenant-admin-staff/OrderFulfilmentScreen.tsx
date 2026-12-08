import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Screen } from '../../components/Screen';
import { PrimaryButton } from '../../components/PrimaryButton';
import { OtpInput } from '../../components/OtpInput';
import { StatusBadge } from '../../components/StatusBadge';
import { createTypedClient } from '../../api/client';
import { formatRupees } from '../../theme/money';
import type { TenantAdminStaffStackParamList } from '../../navigation/TenantAdminStaffNavigator';
import type { paths } from '../../api/generated/005-staff-order-fulfilment-otp';

type Props = NativeStackScreenProps<TenantAdminStaffStackParamList, 'OrderFulfilment'>;

const client = createTypedClient<paths>();

type OrderDetail = {
  reference: string;
  items: { name: string; quantity: number; price: number }[];
  total_amount: number;
  /** Returned by the API all along; the local type simply never listed it. */
  placed_at: string;
  /** Drives which half of this screen is shown — preparation or handover. */
  status: 'order_placed' | 'order_ready';
};

/**
 * UI Design §5.7 — item/total detail, 6-digit numeric OTP input, Verify &
 * Deliver. The correct code is never fetched or shown here (FR-009) — only
 * what Staff types is ever submitted (specs/005).
 *
 * Reached in BOTH incoming states now, not just order_ready. The item list
 * is the point while an order is still being cooked, so the screen shows
 * the dishes either way and swaps only the action beneath them:
 *
 *   order_placed  the items, and a Mark ready button
 *   order_ready   the items, and the pickup-code handover
 *
 * Which is why the code entry is gated on status rather than always
 * rendered: offering it for an order still in the kitchen would invite a
 * code the server is bound to refuse.
 */
export function OrderFulfilmentScreen({ route, navigation }: Props) {
  const { orderId } = route.params;
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loadingOrder, setLoadingOrder] = useState(true);
  const [code, setCode] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [delivered, setDelivered] = useState(false);
  const [markingReady, setMarkingReady] = useState(false);

  /** Total dishes, not line count — matches the "N items" the queue card
      shows for the same order, so the two screens cannot disagree. */
  const itemCount = order?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  const load = useCallback(async () => {
    const { data, error } = await client.GET('/tenant/staff/orders/{orderId}', {
      params: { path: { orderId } },
    });
    if (!error && data) {
      setOrder(data as OrderDetail);
    } else {
      setErrorMessage('Could not load this order — it may have already been delivered.');
    }
    setLoadingOrder(false);
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Same transition the queue's own Ready control performs, offered here
   * too so staff who opened an order to read its items can act without
   * going back. Reloads rather than patching state locally: marking ready
   * is what unlocks the handover half of this screen, and the server is
   * what decides the status.
   */
  async function handleMarkReady() {
    setMarkingReady(true);
    setErrorMessage(null);
    const { error } = await client.POST('/tenant/staff/orders/{orderId}/ready', {
      params: { path: { orderId } },
    });
    if (error) {
      setErrorMessage((error as { message?: string })?.message ?? 'Could not mark the order ready.');
    } else {
      await load();
    }
    setMarkingReady(false);
  }

  async function handleVerify() {
    if (!code.trim()) {
      setErrorMessage('Ask the student for their pickup code.');
      return;
    }

    setVerifying(true);
    setErrorMessage(null);
    try {
      const { data, error, response } = await client.POST('/tenant/staff/orders/{orderId}/verify', {
        params: { path: { orderId } },
        body: { code: code.trim() },
      });

      if (error) {
        // 409: already delivered (FR-008). 422: mismatch (FR-007) — clear
        // inline error, order unchanged, retry immediately, no attempt limit.
        setErrorMessage(
          (error as { message?: string })?.message ??
            (response.status === 409
              ? 'This order has already been delivered.'
              : 'That code does not match. Please try again.'),
        );
        // Clear the held value as well as the boxes, so Verify can never
        // resubmit a stale code after a mismatch.
        setCode('');
        return;
      }

      setDelivered(true);
      Alert.alert('Delivered', `Order ${order?.reference ?? ''} marked delivered.`, [
        { text: 'Back to Incoming Orders', onPress: () => navigation.navigate('IncomingOrders') },
      ]);
      void data;
    } catch {
      setErrorMessage('Could not reach the server. Please check your connection and try again.');
    } finally {
      setVerifying(false);
    }
  }

  if (loadingOrder) {
    return <Screen surface="admin" title="Order Fulfilment" specRef="UI Design §5.7" />;
  }

  return (
    /* surface="admin" to match the loading branch above — without it the
       ground changed colour the moment the order loaded. `subtitle` is
       deliberately not passed: Screen accepts it but never renders it, so
       the reference is shown in the identity block below instead. */
    <Screen surface="admin" title="Order Fulfilment" specRef="UI Design §5.7">
      <View className="gap-3">
        {order ? (
          <>
            {/* Which order this is. Staff read these back to the student to
                confirm they are handing over the right food, and until now
                the screen showed none of it: `Screen` accepts a `subtitle`
                prop but never renders it, so the reference passed in was
                silently dropped, and the stack header's title is empty.
                The result was a bare list of dishes with nothing tying it
                to an order. */}
            <View className="gap-xs pb-sm">
              <View className="flex-row items-start justify-between gap-sm">
                <Text className="text-title text-text-primary" numberOfLines={1}>
                  #{order.reference}
                </Text>
                <StatusBadge status={order.status} />
              </View>
              <Text className="text-label text-text-secondary">
                Placed{' '}
                {new Date(order.placed_at).toLocaleTimeString(undefined, {
                  hour: 'numeric',
                  minute: '2-digit',
                })}
                {' · '}
                {itemCount} item{itemCount === 1 ? '' : 's'}
              </Text>
            </View>

            {order.items.map((item, index) => (
              <View key={index} className="flex-row justify-between">
                <Text className="text-body text-text-primary">
                  {item.quantity} × {item.name}
                </Text>
                <Text className="text-body text-text-secondary">{formatRupees(item.price * item.quantity)}</Text>
              </View>
            ))}
            <View className="flex-row justify-between border-t border-border pt-2 mt-1">
              <Text className="text-body-bold text-text-primary">Total</Text>
              <Text className="text-price text-text-primary">{formatRupees(order.total_amount)}</Text>
            </View>
          </>
        ) : null}

        {/* Still being cooked: the items above are the whole point of the
            visit, and the only action available is to announce readiness.
            No code entry here — the server would refuse it, and offering
            it would read as a broken field. */}
        {order && order.status === 'order_placed' ? (
          <>
            <Text className="text-caption text-text-secondary mt-sm">
              Mark this ready once it is on the counter. The diner is notified and can then collect it
              with their pickup code.
            </Text>
            {errorMessage ? <Text className="text-body text-red-strong">{errorMessage}</Text> : null}
            <PrimaryButton
              label="Mark ready"
              onPress={handleMarkReady}
              loading={markingReady}
              disabled={markingReady}
            />
          </>
        ) : !delivered ? (
          <>
            {/* The `Fulfilment` artboard: six segmented boxes, and on a
                wrong code "the boxes clear so you can retry". Clearing is
                driven by `error` rather than by the component judging the
                code — only the server knows, and a mismatch leaves the
                order completely untouched (FR-018). */}
            <Text className="text-body-bold text-text-primary mt-sm">Enter the student's code</Text>
            <Text className="text-caption text-text-secondary">6 digits, shown on their phone</Text>
            <OtpInput
              onComplete={setCode}
              error={Boolean(errorMessage)}
              editable={!verifying}
              accessibilityLabel="Enter the 6-digit pickup code"
            />
            {errorMessage ? <Text className="text-body text-red-strong">{errorMessage}</Text> : null}
            <PrimaryButton
              label="Verify & Deliver"
              onPress={handleVerify}
              loading={verifying}
              disabled={verifying}
            />
          </>
        ) : (
          <Text className="text-body-bold text-mint-strong">Delivered ✓</Text>
        )}
      </View>
    </Screen>
  );
}
