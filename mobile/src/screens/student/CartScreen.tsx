import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import RazorpayCheckout from 'react-native-razorpay';
import { Screen } from '../../components/Screen';
import { Icon } from '../../components/Icon';
import { productTint, tile } from '../../theme/accents';
import { colors, radius, spacing } from '../../theme/tokens';
import { EmptyState } from '../../components/EmptyState';
import { createTypedClient } from '../../api/client';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCart } from '../../cart/CartContext';
import { formatRupees } from '../../theme/money';
import { getProcessingFeePaise } from '../../config/tenant';
import { getRazorpayConfigId, getRazorpayKeyId } from '../../config/tenant';
import type { StudentStackParamList } from '../../navigation/StudentNavigator';
import type { paths } from '../../api/generated/006-student-browse-cart-checkout';

type Props = NativeStackScreenProps<StudentStackParamList, 'Cart'>;

const client = createTypedClient<paths>();

type Product = {
  id: string;
  name: string;
  description: string;
  price: number;
  /** Was omitted from this type entirely, so the field the API already
      returns was fetched and then discarded — which is why every cart line
      fell back to the placeholder cloche. */
  image_url: string | null;
};

/**
 * UI Design §4.6 — line items, Total Amount, payment method selector
 * (auto-selected, single V1 option), Place Order. On success, launches
 * Razorpay checkout — but the order's actual status always comes from the
 * backend webhook (FR-011), never the checkout SDK's own resolve/reject, so
 * both branches below land on OrderDetailScreen and let it show whatever
 * the server currently reports.
 */
export function CartScreen({ navigation }: Props) {
  const { quantities, setQuantity, clear } = useCart();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [placing, setPlacing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [unavailableIds, setUnavailableIds] = useState<string[]>([]);

  /**
   * The cart's lines are the intersection of this list and the locally held
   * quantities, so a failed load used to collapse a full cart to zero lines
   * and render "Your cart is empty" — the diner's items appear to have been
   * thrown away. `loadFailed` keeps that case distinct from a genuinely
   * empty cart.
   */
  const [loadFailed, setLoadFailed] = useState(false);
  // Read here, not inside the footer's style object, because the footer has
  // to cancel Screen's bottom padding exactly — see its own note below.
  const insets = useSafeAreaInsets();

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const { data, error } = await client.GET('/student/products', {});
      if (error || !data) {
        setLoadFailed(true);
        return;
      }
      setProducts(data.filter((p): p is Product => Boolean(p.id && p.name)) as Product[]);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  const lines = products
    .filter((p) => (quantities[p.id] ?? 0) > 0)
    .map((p) => ({ product: p, quantity: quantities[p.id] }));
  const itemsTotalInPaise = lines.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
  /**
   * Display-only copy of the server's ORDER_PROCESSING_FEE_PAISE. The
   * server adds the real fee when it builds the order — `placeOrder` below
   * already pays whatever `data.total_amount` comes back as, so a
   * disagreement between this build and the backend changes the preview,
   * never the charge.
   */
  const processingFeeInPaise = getProcessingFeePaise();
  const totalInPaise = itemsTotalInPaise + processingFeeInPaise;

  async function handlePlaceOrder() {
    if (lines.length === 0) return;
    setPlacing(true);
    setErrorMessage(null);
    setUnavailableIds([]);
    try {
      const { data, error, response } = await client.POST('/student/orders', {
        body: { items: lines.map((line) => ({ product_id: line.product.id, quantity: line.quantity })) },
      });

      if (error || !data?.id) {
        const body = (error ?? {}) as { message?: string; unavailable_product_ids?: string[] };
        if (response.status === 409 && body.unavailable_product_ids) {
          setUnavailableIds(body.unavailable_product_ids);
          setErrorMessage(body.message ?? 'Some items in your cart are no longer available.');
        } else {
          setErrorMessage(body.message ?? 'Could not place your order. Please try again.');
        }
        return;
      }

      const orderId = data.id;
      const gatewayRef = data.payment_session?.gateway_ref;
      const keyId = getRazorpayKeyId();
      const configId = getRazorpayConfigId();

      if (gatewayRef && keyId) {
        try {
          await RazorpayCheckout.open({
            key: keyId,
            amount: data.total_amount ?? totalInPaise,
            currency: 'INR',
            order_id: gatewayRef,
            name: 'GenzFeast',
            description: 'Canteen order',
            // BRD/PRD V1 scope: UPI-only. `method` is what the React Native
            // Standard SDK actually documents/enforces; config_id (Dashboard
            // Payment Methods Configuration) is sent too in case a future
            // SDK version honors it, but isn't relied on alone — a live test
            // showed a wallet (Airtel Money) payment going through with
            // config_id set but no `method` restriction.
            method: {
              upi: '1',
              card: '0',
              netbanking: '0',
              wallet: '0',
              paylater: '0',
            },
            ...(configId ? { config_id: configId } : {}),
          });
        } catch (checkoutError) {
          // The diner closed the sheet, or the SDK reported a failure.
          // Either way Razorpay sends NO webhook for a dismissal, so
          // without this the order would sit in payment_pending forever —
          // stuck in Upcoming, and still occupying their single
          // unresolved-order slot so they could not order again.
          //
          // Still not the authority on what happened at the gateway
          // (FR-011): the endpoint only moves payment_pending ->
          // payment_cancelled, and a later success webhook reclaims it if
          // the payment did in fact go through. Best-effort and silent —
          // the diner has already walked away from checkout.
          //
          // The rejection is forwarded as DIAGNOSTICS, which this used to
          // discard by catching without a binding. react-native-razorpay
          // rejects with the SDK's payment data plus `code` and
          // `description` (RazorpayModuleImpl.onPaymentError), and those
          // are the only evidence of WHY the sheet closed — a diner
          // dismissing it and the sheet failing to load both land here.
          // Recorded, not interpreted: the order's outcome is unchanged.
          const gatewayError = checkoutError as { code?: unknown; description?: unknown } | undefined;
          const code = typeof gatewayError?.code === 'number' ? gatewayError.code : undefined;
          const description =
            typeof gatewayError?.description === 'string' ? gatewayError.description.slice(0, 500) : undefined;
          console.warn('[checkout] Razorpay sheet closed', { code, description });
          await client
            .POST('/student/orders/{orderId}/payment-cancelled', {
              params: { path: { orderId } },
              body: {
                ...(code !== undefined ? { gateway_error_code: code } : {}),
                ...(description ? { gateway_error_description: description } : {}),
              },
            })
            .catch(() => undefined);
        }
      } else {
        Alert.alert('Payment not configured', 'Razorpay is not set up on this build yet. Showing your order as-is.');
      }

      clear();
      navigation.replace('OrderDetail', { orderId });
    } catch {
      setErrorMessage('Could not reach the server. Please check your connection and try again.');
    } finally {
      setPlacing(false);
    }
  }

  if (loading) {
    return <Screen title="Cart" specRef="UI Design §4.6" />;
  }

  // Before the empty-cart branch: without the menu there is no way to know
  // whether the cart is empty, so saying so would be a guess.
  if (loadFailed) {
    return (
      <Screen title="Cart" specRef="UI Design §4.6">
        <View className="gap-xs items-center p-md">
          <Text className="text-body text-red-strong">Could not load your cart.</Text>
          <Text className="text-caption text-text-secondary">
            Your items are still here — check your connection and try again.
          </Text>
          <Pressable onPress={loadProducts} accessibilityRole="button" className="min-h-touch justify-center">
            <Text className="text-label-lg text-link">Retry</Text>
          </Pressable>
        </View>
      </Screen>
    );
  }

  if (lines.length === 0) {
    return (
      <Screen title="Cart" specRef="UI Design §4.6" scroll={false}>
        <View className="flex-1">
          {/* Same header row as the filled cart — the back control must be
              present whether or not there are items. */}
          <View className="flex-row items-center gap-sm pb-md">
            <Pressable
              onPress={() => navigation.goBack()}
              accessibilityRole="button"
              accessibilityLabel="Back"
              style={{ borderWidth: 1, borderColor: colors.borderSoft }}
              className="w-touch h-touch rounded-pill bg-surface items-center justify-center"
            >
              <Icon name="chevronLeft" size={20} color={colors.espresso} />
            </Pressable>
            <Text className="flex-1 text-title text-text-primary">Your cart</Text>
          </View>
          <View className="flex-1 items-center justify-center">
            <EmptyState icon="🛒" title="Your cart is empty" subtitle="Add items from Home to get started." />
          </View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen title="Cart" specRef="UI Design §4.6" scroll={false}>
      <View className="flex-1">
        {/* Section 07. Header row, line cards with a tint tile + stepper, a
            fulfilment/total card, and a white pinned footer carrying the UPI
            option and Place order. */}
        <View className="flex-row items-center gap-sm pb-md">
          <Pressable
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{ borderWidth: 1, borderColor: colors.borderSoft }}
            className="w-touch h-touch rounded-pill bg-surface items-center justify-center"
          >
            <Icon name="chevronLeft" size={20} color={colors.espresso} />
          </Pressable>
          <Text className="flex-1 text-title text-text-primary">Your cart</Text>
          <View
            style={{ borderWidth: 1, borderColor: colors.borderSoft }}
            className="bg-surface rounded-pill px-md py-xs"
          >
            <Text className="text-label text-text-primary">
              {lines.length} {lines.length === 1 ? 'item' : 'items'}
            </Text>
          </View>
        </View>

        <View className="flex-1">
          <View className="gap-sm">
            {lines.map(({ product, quantity }) => {
              const gone = unavailableIds.includes(product.id);
              return (
                <View
                  key={product.id}
                  style={{ borderRadius: radius['4xl'], borderWidth: 1, borderColor: colors.border, opacity: gone ? 0.6 : 1 }}
                  className="bg-surface p-sm flex-row items-center gap-sm"
                >
                  <View
                    style={{ width: 64, height: 64, borderRadius: radius.xl, backgroundColor: productTint(product.id) }}
                    /* overflow-hidden so the photo is clipped to the tile's
                       rounded corners rather than squaring them off. */
                    className="items-center justify-center overflow-hidden"
                  >
                    {/* Same layering ProductCard uses on Home: the tinted
                        tile and cloche are the GROUND, visible only for a
                        product with no photo, and the image covers them
                        when there is one. Keeping the order means a
                        slow-loading or broken image degrades to the
                        placeholder instead of a blank tile. */}
                    <Icon name="cloche" size={28} color={colors.textBody} />
                    {product.image_url ? (
                      <Image
                        source={{ uri: product.image_url }}
                        className="w-full h-full absolute"
                        resizeMode="cover"
                        accessibilityLabel={product.name}
                      />
                    ) : null}
                  </View>
                  <View className="flex-1 gap-glyph">
                    <Text className="text-body-bold text-text-primary" numberOfLines={1}>{product.name}</Text>
                    {product.description ? (
                      <Text className="text-caption text-text-secondary" numberOfLines={1}>{product.description}</Text>
                    ) : null}
                    <Text className="text-caption text-text-secondary">{formatRupees(product.price)} each</Text>
                  </View>
                  <View className="items-end gap-xs">
                    <Text className="text-body-bold text-text-primary">{formatRupees(product.price * quantity)}</Text>
                    {gone ? (
                      <Text className="text-caption text-red-strong">Unavailable</Text>
                    ) : (
                      <View
                        style={{ height: 36, backgroundColor: colors.disabledFill, borderRadius: radius.pill }}
                        className="flex-row items-center"
                      >
                        <Pressable
                          onPress={() => setQuantity(product.id, quantity - 1)}
                          accessibilityRole="button"
                          accessibilityLabel={`Remove one ${product.name}`}
                          style={{ width: 34, height: 36 }}
                          className="items-center justify-center"
                        >
                          <Icon name="chevronLeft" size={14} color={colors.espresso} />
                        </Pressable>
                        <Text className="text-label-bold text-text-primary" style={{ minWidth: 14, textAlign: 'center' }}>
                          {quantity}
                        </Text>
                        <Pressable
                          onPress={() => setQuantity(product.id, quantity + 1)}
                          accessibilityRole="button"
                          accessibilityLabel={`Add one ${product.name}`}
                          style={{ width: 34, height: 36 }}
                          className="items-center justify-center"
                        >
                          <Icon name="plus" size={14} color={colors.espresso} />
                        </Pressable>
                      </View>
                    )}
                  </View>
                </View>
              );
            })}

            <View
              style={{ borderRadius: radius['4xl'], borderWidth: 1, borderColor: colors.border }}
              className="bg-surface p-md gap-md mt-sm"
            >
              <View className="flex-row items-center gap-sm">
                <View
                  style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: tile('sun').backgroundColor }}
                  className="items-center justify-center"
                >
                  <Icon name="pin" size={19} color={tile('sun').color} />
                </View>
                <View className="flex-1">
                  <Text className="text-caption text-text-secondary">Fulfilment</Text>
                  <Text className="text-body-bold text-text-primary">Canteen Pickup</Text>
                </View>
              </View>
              <View style={{ height: 1, backgroundColor: colors.border }} />
              {/* Subtotal + fee only appear when a fee is configured. With
                  no fee the card keeps its original single "Total amount"
                  row, so a tenant that charges nothing sees no change. */}
              {processingFeeInPaise > 0 ? (
                <>
                  <View className="flex-row items-baseline justify-between">
                    <Text className="text-label-lg text-text-body">Item total</Text>
                    <Text className="text-body-bold text-text-primary">{formatRupees(itemsTotalInPaise)}</Text>
                  </View>
                  <View className="flex-row items-baseline justify-between">
                    <Text className="text-label-lg text-text-body">Processing fee</Text>
                    <Text className="text-body-bold text-text-primary">{formatRupees(processingFeeInPaise)}</Text>
                  </View>
                  <View style={{ height: 1, backgroundColor: colors.border }} />
                </>
              ) : null}
              <View className="flex-row items-baseline justify-between">
                <Text className="text-label-lg text-text-body">Total amount</Text>
                <Text className="text-display-xs text-text-primary">{formatRupees(totalInPaise)}</Text>
              </View>
            </View>

            {errorMessage ? <Text className="text-body text-red-strong pt-sm">{errorMessage}</Text> : null}
          </View>
        </View>

        {/* Pinned white footer — the artboard bleeds it edge-to-edge with a
            rounded top. Negative margins cancel Screen's own padding so it
            meets the screen edges.
            
            The bottom margin must cancel the FULL bottom padding, which is
            now `spacing.md + insets.bottom` (Screen.tsx) rather than a flat
            16 — otherwise the white surface stops short of the physical
            edge and leaves a cream strip above the navigation bar. The
            surface therefore reaches the true bottom and the CONTENT is
            lifted clear of the bar by its own paddingBottom instead. That
            split is the point: background bleeds, controls do not. */}
        <View
          style={{
            marginHorizontal: -spacing.md,
            marginBottom: -(spacing.md + insets.bottom),
            paddingBottom: spacing.lg + insets.bottom,
            borderTopLeftRadius: radius['6xl'],
            borderTopRightRadius: radius['6xl'],
            borderTopWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface,
          }}
          className="flex-row items-center gap-sm px-md pt-md"
        >
          <View
            style={{ height: 56, borderWidth: 1.5, borderColor: colors.espresso, borderRadius: radius['2xl'] }}
            className="flex-1 flex-row items-center gap-sm px-md"
          >
            <View
              style={{ width: 18, height: 18, borderRadius: radius.pill, borderWidth: 2, borderColor: colors.espresso }}
              className="items-center justify-center"
            >
              <View style={{ width: 8, height: 8, borderRadius: radius.pill, backgroundColor: colors.espresso }} />
            </View>
            <View>
              <Text className="text-label-bold text-text-primary">UPI</Text>
              <Text className="text-caption text-text-secondary">via Razorpay</Text>
            </View>
          </View>
          <Pressable
            onPress={handlePlaceOrder}
            disabled={placing}
            accessibilityRole="button"
            style={{ height: 56, backgroundColor: colors.espresso, borderRadius: radius.pill, opacity: placing ? 0.6 : 1 }}
            className="px-lg flex-row items-center gap-xs"
          >
            <Text className="text-price text-surface">Place order</Text>
            <Icon name="arrowRight" size={16} color={colors.surface} />
          </Pressable>
        </View>
      </View>
    </Screen>
  );
}
