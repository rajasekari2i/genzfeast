/**
 * "Today" / "Yesterday" / "Monday" / "12 Nov 2026" — the section headers on
 * the staff Order History screen.
 *
 * Deliberately compares CALENDAR DAYS, not elapsed hours: an order from
 * 11pm last night is "Yesterday" at 1am, even though it is two hours old,
 * because that is how the person at the counter thinks about it.
 *
 * Weekday names cover the six days before yesterday, so a week never shows
 * two "Monday" sections — day 7 back is already a date.
 */

/** Midnight of the given instant, in the DEVICE's timezone — the counter's own day. */
function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

const MS_PER_DAY = 86_400_000;

/** Whole calendar days between two instants, ignoring clock time. */
export function daysApart(from: Date, to: Date): number {
  return Math.round((startOfLocalDay(to).getTime() - startOfLocalDay(from).getTime()) / MS_PER_DAY);
}

/**
 * The header's name half. `now` is injectable so this is testable and so a
 * long-lived screen can re-label without a clock of its own.
 */
export function dayName(date: Date, now: Date = new Date()): string {
  const delta = daysApart(date, now);
  if (delta <= 0) return 'Today';
  if (delta === 1) return 'Yesterday';
  if (delta < 7) return date.toLocaleDateString(undefined, { weekday: 'long' });
  return formatDayDate(date);
}

/** The date half, e.g. "12 Nov 2026". */
export function formatDayDate(date: Date): string {
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Stable key for grouping — local calendar date, NOT the ISO string, whose
 * UTC date flips at 5:30am IST and would split one canteen day in two.
 */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/**
 * "Morning" / "Afternoon" / "Evening" / "Night" — the Dashboard greeting.
 *
 * The greeting was hardcoded to "Morning", which is wrong for most of the
 * day a canteen is actually open and reads as broken to anyone working an
 * afternoon or evening shift.
 *
 * Bands are the DEVICE's local clock, same as every other label in this
 * file: the person reading it is standing in the canteen, so their phone's
 * own idea of the time is the right one.
 *
 * Night exists rather than letting Evening run to midnight — someone
 * opening up at 5am or closing down at 11pm should not be told it is
 * evening. `now` is injectable for the same reason it is on `dayName`:
 * testability, and so a long-lived screen can re-label without its own
 * clock.
 */
export function greetingFor(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return 'Night';
  if (hour < 12) return 'Morning';
  if (hour < 17) return 'Afternoon';
  if (hour < 21) return 'Evening';
  return 'Night';
}
