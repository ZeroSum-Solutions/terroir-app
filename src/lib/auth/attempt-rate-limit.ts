import { createHash } from "node:crypto";
import { rateLimit, type RateLimitResult } from "@/lib/api/rate-limit";
import { trustedClientAddress } from "./client-address";

export const AUTH_ATTEMPT_LIMIT = 5;
export const AUTH_ATTEMPT_WINDOW_MS = 60_000;
/** Above the limit for one address, so one address alone can never use up someone's email. */
export const EMAIL_ATTEMPT_LIMIT = 10;

const FAMILIAR_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAMILIAR = 10_000;
/** `email-hash address` pairs that have signed in, oldest first, with when each is forgotten. */
const familiar = new Map<string, number>();

/** Hashed, so the key has a fixed size and no list of who tried is kept in memory. */
function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function isFamiliar(pair: string): boolean {
  return (familiar.get(pair) ?? 0) > Date.now();
}

/** Callers whose address is unknown share one allowance: strict, and no header can move them out of it. */
export function consumeAuthAttempt(headers: Headers, scope = "auth-attempt"): RateLimitResult {
  return rateLimit(
    `${scope}:${trustedClientAddress(headers) ?? "unknown"}`,
    AUTH_ATTEMPT_LIMIT,
    AUTH_ATTEMPT_WINDOW_MS,
  );
}

/**
 * The address limit, then a limit for the email across all addresses, so that
 * many addresses cannot guess one person's password together.
 *
 * Someone with several addresses could keep that second limit used up. It
 * therefore lasts a minute at most, refused attempts do not extend it, and an
 * address where this email signed in before skips it. The email is counted as
 * typed, before Auth sees it, so the answer is the same with or without an account.
 */
export function consumeSignInAttempt(headers: Headers, email: string): RateLimitResult {
  const byAddress = consumeAuthAttempt(headers);
  if (!byAddress.ok) return byAddress;
  const address = trustedClientAddress(headers);
  if (address && isFamiliar(`${emailKey(email)} ${address}`)) return byAddress;
  return rateLimit(`sign-in-email:${emailKey(email)}`, EMAIL_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS);
}

/** Call only after Auth has confirmed the sign-in. Held in memory: a restart forgets it. */
export function rememberSignIn(headers: Headers, email: string): void {
  const address = trustedClientAddress(headers);
  if (!address) return;
  const pair = `${emailKey(email)} ${address}`;
  familiar.delete(pair);
  familiar.set(pair, Date.now() + FAMILIAR_MS);
  if (familiar.size > MAX_FAMILIAR) familiar.delete(familiar.keys().next().value ?? pair);
}

/** For tests only. */
export function __forgetSignInsForTests(): void {
  familiar.clear();
}
