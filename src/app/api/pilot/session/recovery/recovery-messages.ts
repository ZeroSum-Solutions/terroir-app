import { NEW_PASSWORD_MAX_BYTES, NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";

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
  PASSWORD_SHORT: { status: 400, message: `Use at least ${NEW_PASSWORD_MIN} characters.` },
  PASSWORD_LONG: { status: 400, message: "That password is too long. Use a shorter one." },
  PASSWORD_MISMATCH: { status: 400, message: "The two passwords don't match. Type them again." },
  PASSWORD_WEAK: { status: 422, message: "That password is too easy to guess, and the link is used up now. Ask for a new link and choose a stronger password." },
  PASSWORD_SAME: { status: 422, message: `That is already this account's password, so sign in with it. The link is used up now. Other devices may still be signed in: ${END_OTHER_SESSIONS}.` },
  PASSWORD_UNCONFIRMED: { status: 503, message: `We couldn't confirm the change, and the link may be used up. Try signing in with the new password, and if that fails, ask for a new link. Other devices may still be signed in: ${END_OTHER_SESSIONS}.` },
} as const;

export type RecoveryRefusal = keyof typeof RECOVERY_REFUSALS;

/** What is wrong with a new password before it is sent, or null. The browser and the route use the same rule. */
export function newPasswordProblem(password: string, confirm: string): RecoveryRefusal | null {
  if ([...password].length < NEW_PASSWORD_MIN) return "PASSWORD_SHORT";
  if (new TextEncoder().encode(password).length > NEW_PASSWORD_MAX_BYTES) return "PASSWORD_LONG";
  return password === confirm ? null : "PASSWORD_MISMATCH";
}
