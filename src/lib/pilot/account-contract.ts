import { z } from "zod";

/** GET /api/pilot/account: who the server says is signed in. An account can exist without an email address. */
export const signedInAccountSchema = z.object({ accountId: z.string().min(1), email: z.string().min(1).nullable() }).strict();
export type SignedInAccount = z.infer<typeof signedInAccountSchema>;

/** `accountId` is the account the form is showing. The server changes nothing when someone else is signed in. */
export const changePasswordRequestSchema = z.object({
  accountId: z.string().min(1).max(64),
  currentPassword: z.string().max(1024),
  newPassword: z.string().max(1024),
  confirmation: z.string().max(1024),
}).strict();
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const passwordChangedSchema = z.object({ changed: z.literal(true), otherDevicesSignedOut: z.boolean() }).strict();
export const passwordRefusalSchema = z.object({ code: z.string(), message: z.string().min(1) });
/** What the app's request gate answers before a route runs. */
export const gateRefusalSchema = z.object({ message: z.literal("Request not allowed.") }).strict();
export const NOT_ALLOWED = "The app refused this request, so nothing was changed. Reload the page, then try again.";

export const NEW_PASSWORD_MIN = 8;
/** Auth stores no more than this many bytes of a password and refuses a longer one. */
export const NEW_PASSWORD_MAX_BYTES = 72;

export const CURRENT_PASSWORD_WRONG = "CURRENT_PASSWORD_WRONG";
export const ACCOUNT_CHANGED = "ACCOUNT_CHANGED";

/** The save was sent and no answer came back, so neither "changed" nor "not changed" would be true. */
export const PASSWORD_OUTCOME_UNKNOWN =
  "We couldn't confirm the change, so your password may or may not be the new one. Try again with your current password. If it isn't accepted, the new one may already be in use.";

/** Ending a sign-in stops it being renewed. The pass a device already holds can still reach stored data until it runs out. */
export const ACCESS_LINGERS = "A device that was already signed in can keep some access for up to an hour.";

/** What is wrong with the three typed passwords, in plain words, or null. The page and the server both ask this. */
export function passwordProblem(input: Omit<ChangePasswordRequest, "accountId">): string | null {
  if (input.currentPassword === "") return "Enter your current password.";
  if ([...input.newPassword].length < NEW_PASSWORD_MIN) return `Use at least ${NEW_PASSWORD_MIN} characters for the new password.`;
  if (new TextEncoder().encode(input.newPassword).length > NEW_PASSWORD_MAX_BYTES) return `That new password is too long. Use up to ${NEW_PASSWORD_MAX_BYTES} plain letters, numbers and symbols. Accented letters and emoji count for more.`;
  if (input.newPassword !== input.confirmation) return "The two new passwords don't match. Type the new one again.";
  if (input.newPassword === input.currentPassword) return "Choose a new password that is different from your current one.";
  return null;
}
