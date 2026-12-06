/**
 * Shared field rules for the forms a user fills in about themselves —
 * Register and Edit Profile today.
 *
 * Each rule mirrors a server-side one (`RegisterStudentDto`,
 * `UpdateProfileDto`). The client copy exists only to turn a 400 into a
 * fast, field-anchored message; the server stays the enforcement point, so
 * these must never be *stricter* than their server counterparts — a client
 * rule that rejects a value the API would accept is a bug the user cannot
 * work around.
 *
 * They live here rather than in each screen so the same field cannot end up
 * validated two different ways depending on which screen you reached it
 * from.
 */

/**
 * Letters and spaces only, starting and ending with a letter. Interior
 * spaces pass, so multi-part names are fine; the letter anchors are what
 * reject a whitespace-only name, which a bare non-empty check lets through.
 */
const NAME_PATTERN = /^[A-Za-z]+(?: +[A-Za-z]+)*$/;

const MOBILE_PATTERN = /^\d{10}$/;

/**
 * Deliberately loose: one @, something either side, a dot in the domain.
 * The authority on a deliverable address is the server's own `@IsEmail`, and
 * a stricter client regex only ever rejects addresses that are in fact
 * valid.
 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Returns the message to show under the field, or null when it is fine. */
export function validateName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter your full name.';
  if (!NAME_PATTERN.test(trimmed)) return 'Use letters and spaces only — no numbers or symbols.';
  return null;
}

export function validateMobile(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter your mobile number.';
  if (!MOBILE_PATTERN.test(trimmed)) return 'Enter a 10 digit mobile number.';
  return null;
}

export function validateEmail(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter your email id.';
  if (!EMAIL_PATTERN.test(trimmed)) return 'Enter a valid email id.';
  return null;
}
