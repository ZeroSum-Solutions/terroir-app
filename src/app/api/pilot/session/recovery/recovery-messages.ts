import { NEW_PASSWORD_MAX_BYTES, NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";

/**
 * How long someone has between Continue and Save password. A person who walks away leaves the form open for whoever
 * picks up the tablet, so it is only what choosing and typing a password twice needs. The server allows a minute more
 * for clocks that differ.
 */
export const RECOVERY_SECONDS = 5 * 60;

/** Where to end sessions that a reset may have left. The words are the button's own, on `/pilot/account`. */
export const END_OTHER_SESSIONS = "sign in, open Account and choose “Sign out on every device”";

/** Every answer the password recovery routes give, in the words the pages show. The browser imports it too. */
export const RECOVERY_REFUSALS = {
  NOT_ALLOWED: { status: 403, message: "Request not allowed." },
  REQUEST_INVALID: { status: 400, message: "Check the details and try again." },
  EMAIL_INVALID: { status: 400, message: "Enter a valid email address." },
  TOO_MANY: { status: 429, message: "Too many attempts. Wait a minute, then try again." },
  UNAVAILABLE: { status: 503, message: "Password reset isn't available right now. Try again in a few minutes." },
  LINK_INVALID: { status: 410, message: "This link has expired or was already used." },
  LINK_REQUIRED: { status: 403, message: "This reset isn't open on this device any more." },
  PASSWORD_SHORT: { status: 400, message: `Use at least ${NEW_PASSWORD_MIN} characters.` },
  PASSWORD_LONG: { status: 400, message: "That password is too long. Use a shorter one." },
  PASSWORD_MISMATCH: { status: 400, message: "The two passwords don't match. Type them again." },
  PASSWORD_WEAK: { status: 422, message: "That password is too easy to guess. Choose a stronger one." },
  PASSWORD_SAME: { status: 422, message: `That is already this account's password. Choose a different one, or sign in with it. Other devices may still be signed in: ${END_OTHER_SESSIONS}.` },
  PASSWORD_UNCONFIRMED: { status: 503, message: `We couldn't confirm the change. Try again, or try signing in with the new password. Other devices may still be signed in: ${END_OTHER_SESSIONS}.` },
  RESET_NOT_ENDED: { status: 503, message: "The reset is closed on this device, but we couldn't confirm that it ended on our side." },
} as const;

export type RecoveryRefusal = keyof typeof RECOVERY_REFUSALS;

/** What is wrong with a new password before it is sent, or null. The browser and the route use the same rule. */
export function newPasswordProblem(password: string, confirm: string): RecoveryRefusal | null {
  if ([...password].length < NEW_PASSWORD_MIN) return "PASSWORD_SHORT";
  if (new TextEncoder().encode(password).length > NEW_PASSWORD_MAX_BYTES) return "PASSWORD_LONG";
  return password === confirm ? null : "PASSWORD_MISMATCH";
}
