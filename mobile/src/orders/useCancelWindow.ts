import { useEffect, useState } from 'react';

/**
 * Whether an order's cancel control should be on screen right now.
 *
 * The rule itself is the server's: it sends `cancellable_until` as an
 * absolute instant (null when the order can never be cancelled), and this
 * only compares it to the clock. Nothing here knows what the window is,
 * reads config, or counts minutes since placement — the one place that
 * decides is StudentOrdersService, and a client that re-derived it would
 * eventually disagree with the endpoint it is calling.
 *
 * The `useState` + timer exists for one reason: a deadline that passes
 * while the screen is already open. Without it the control would sit there
 * looking live until something else happened to re-render, and tapping it
 * would get a 409 the diner has no way to have predicted.
 */
export function useCancelWindow(cancellableUntil: string | null | undefined): boolean {
  const deadline = cancellableUntil ? Date.parse(cancellableUntil) : null;
  const valid = deadline !== null && !Number.isNaN(deadline);

  const [open, setOpen] = useState(() => valid && Date.now() < deadline);

  useEffect(() => {
    if (!valid) {
      setOpen(false);
      return;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      setOpen(false);
      return;
    }

    setOpen(true);
    // One timer that fires exactly when the window shuts, rather than a
    // per-second tick: nothing on screen counts down, so a ticking
    // interval would re-render the list once a second to change nothing.
    const timer = setTimeout(() => setOpen(false), remaining);
    return () => clearTimeout(timer);
  }, [deadline, valid]);

  return open;
}
