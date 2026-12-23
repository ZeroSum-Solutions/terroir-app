/** Every answer the password recovery routes give, in the words the pages show. Pure data: the browser imports it too. */
export const RECOVERY_REFUSALS = {
  NOT_ALLOWED: { status: 403, message: "Request not allowed." },
  REQUEST_INVALID: { status: 400, message: "Check the details and try again." },
  EMAIL_INVALID: { status: 400, message: "Enter a valid email address." },
  TOO_MANY: { status: 429, message: "Too many attempts. Wait a minute, then try again." },
  UNAVAILABLE: { status: 503, message: "Password reset isn't available right now. Try again in a few minutes." },
  LINK_INVALID: { status: 410, message: "This link has expired or was already used." },
  LINK_REQUIRED: { status: 403, message: "Open the newest link from your email before you choose a password." },
  PASSWORD_SHORT: { status: 400, message: "Use at least 6 characters." },
  PASSWORD_LONG: { status: 400, message: "That password is too long. Use a shorter one." },
  PASSWORD_MISMATCH: { status: 400, message: "The two passwords don't match. Type them again." },
  PASSWORD_WEAK: { status: 422, message: "That password is too easy to guess. Choose a stronger one." },
  PASSWORD_SAME: { status: 422, message: "That is already this account's password. Choose a different one, or sign in with it." },
  PASSWORD_UNCONFIRMED: { status: 503, message: "We couldn't confirm the change. Try again, or try signing in with the new password." },
} as const;

export type RecoveryRefusal = keyof typeof RECOVERY_REFUSALS;

export const PASSWORD_MIN = 6;
/** Auth hashes with bcrypt, which reads 72 bytes and refuses more. */
export const PASSWORD_MAX_BYTES = 72;

/** What is wrong with a new password before it is sent, or null. The browser and the route use the same rule. */
export function newPasswordProblem(password: string, confirm: string): RecoveryRefusal | null {
  if (password.length < PASSWORD_MIN) return "PASSWORD_SHORT";
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) return "PASSWORD_LONG";
  return password === confirm ? null : "PASSWORD_MISMATCH";
}
