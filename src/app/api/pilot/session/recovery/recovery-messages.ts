import { ACCESS_LINGERS, NEW_PASSWORD_MAX_BYTES, NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";

/** How long an emailed link works. `otp_expiry` in Auth's settings and the email's own words must say the same. */
export const RESET_LINK_MINUTES = 15;

/** Where to end sessions that a reset may have left. The words are the button's own, on `/pilot/account`. */
export const END_OTHER_SESSIONS = "sign in, open Account and choose “Sign out on every device”";

/** What saving does to the account's other sign-ins. A token already handed out works until it runs out. */
export const OTHER_SIGN_INS = `Saving it also signs out your other devices. ${ACCESS_LINGERS}`;

/** Every answer the password recovery routes give, in the words the pages show. The browser imports it too. */
export const RECOVERY_REFUSALS = {
  NOT_ALLOWED: { status: 403, message: "Request not allowed." },
  REQUEST_INVALID: { status: 400, message: "Check the details and try again." },
  EMAIL_INVALID: { status: 400, message: "Enter a valid email address." },
  TOO_MANY: { status: 429, message: "Too many attempts. Wait a minute, then try again." },
  UNAVAILABLE: { status: 503, message: "Password reset isn't available right now. Try again in a few minutes." },
  NOT_OFFERED: { status: 503, message: "Password reset by email isn't set up here. Ask the owner of your venue's account to help you sign in." },
  ACCOUNT_BLOCKED: { status: 403, message: "This account can't be used right now, and a new link won't change that. Ask the owner of your venue's account." },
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
