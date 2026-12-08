import React from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { spacing } from '../theme/tokens';

/**
 * Shared screen shell — every screen renders through this, so theming it once
 * applies the Design Token Set everywhere.
 *
 * `surface` is new in specs/017-ui-refresh: the app has TWO grounds, not one
 * (research R1). Student-facing screens sit on cream; Company Admin and Staff
 * screens sit on a cooler warm grey with navy chrome. A screen DECLARES which
 * it is rather than hardcoding a ground class (contract O2).
 *
 * `title` is never rendered visibly — every screen gets its title from its
 * Stack.Screen options. Kept as the accessibility label.
 *
 * SAFE AREA. This component owns it for the whole app, because nothing else
 * can: every route in every navigator is `headerShown: false`, so React
 * Navigation never contributes an inset, and styles.xml makes both system
 * bars transparent — so content draws UNDER them. Without the padding below,
 * the Android navigation bar sits on top of whatever is at the bottom of the
 * screen (reported on Samsung: the Cart's Place order bar and Profile's Log
 * out button were both half-covered), and the status bar sits on top of
 * whatever is at the top.
 *
 * The app is portrait-locked (AndroidManifest `screenOrientation="portrait"`),
 * so `left`/`right` insets are always 0 here and are deliberately not applied
 * — if that lock is ever lifted, they need adding.
 */
export function Screen({
  title,
  subtitle: _subtitle,
  specRef: _specRef,
  children,
  scroll = true,
  surface = 'student',
  header,
}: {
  title: string;
  subtitle?: string;
  specRef?: string;
  children?: React.ReactNode;
  /**
   * false for a screen that renders its own scrollable list — nesting a
   * scrolling list inside this ScrollView breaks scroll tracking and
   * onEndReached. The screen must then give its content `flex-1`.
   */
  scroll?: boolean;
  /**
   * Which ground this screen sits on (research R1). 'brand' is the
   * CONFIRMATION ground — the 'Order placed' artboard fills the whole screen
   * with brand rather than placing a card on cream, and the feedback
   * acknowledgement follows it.
   */
  surface?: 'student' | 'admin' | 'brand';
  /**
   * Full-bleed chrome rendered ABOVE the padded content — the navy
   * AdminHeader needs to reach the screen edges and own its own padding,
   * so it cannot sit inside `p-md`. Scrolls with the content when
   * `scroll` is true, matching the artboards (the header is part of the
   * page, not a pinned bar).
   */
  header?: React.ReactNode;
}) {
  const ground =
    surface === 'admin' ? 'bg-background-alt' : surface === 'brand' ? 'bg-primary' : 'bg-background';

  const insets = useSafeAreaInsets();
  // A `header` is full-bleed chrome that reaches the screen edges, and
  // AdminHeader/AdminPageHeader already add `insets.top` to their own
  // padding. Adding it again here would double the gap on every admin
  // screen, so the header is left to own the top edge when present.
  const paddingTop = header ? 0 : insets.top;

  if (!scroll) {
    return (
      <View className={`flex-1 ${ground}`} style={{ paddingTop }} accessibilityLabel={title}>
        {header}
        {/* Overrides p-md's bottom padding rather than adding a second box:
            the gap under the last element is the design's 16 PLUS whatever
            the system bar occupies. */}
        <View className="flex-1 p-md" style={{ paddingBottom: spacing.md + insets.bottom }}>
          {children}
        </View>
      </View>
    );
  }
  return (
    <ScrollView
      className={`flex-1 ${ground}`}
      style={{ paddingTop }}
      // On the content container, NOT the ScrollView's own style: this has
      // to be scrollable space so the last item can travel up clear of the
      // navigation bar, not a dead gutter permanently pinned to the frame.
      contentContainerStyle={{ paddingBottom: insets.bottom }}
      accessibilityLabel={title}
    >
      {header}
      <View className="p-md">{children}</View>
    </ScrollView>
  );
}
