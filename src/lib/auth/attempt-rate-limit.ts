import { createHash } from "node:crypto";
import { MAX_BUCKETS, rateLimit, type RateLimitResult } from "@/lib/api/rate-limit";
import { trustedClientAddress } from "./client-address";

export const AUTH_ATTEMPT_LIMIT = 5;
export const AUTH_ATTEMPT_WINDOW_MS = 60_000;
/** Above the limit for one address, so one address alone can never use up someone's email. */
export const EMAIL_ATTEMPT_LIMIT = 10;

/** One address may try this many different emails a minute, so emails never run out of room before addresses do. */
const MAX_EMAILS = MAX_BUCKETS * AUTH_ATTEMPT_LIMIT;

export const FAMILIAR_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_FAMILIAR = 10_000;
/** `email-hash address` pairs that have signed in, oldest first, with when each is forgotten. */
const familiar = new Map<string, number>();

/** Hashed, so the key has a fixed size and no list of who tried is kept in memory. */
function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function isFamiliar(pair: string): boolean {
  return (familiar.get(pair) ?? 0) > Date.now();
}

function byAddress(scope: string, address: string | null): RateLimitResult {
  return rateLimit(address ?? "unknown", AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS, Date.now(), scope);
}

/**
 * Callers whose address is unknown share one allowance: strict, and no header
 * can move them out of it. Each scope is a fixed name with its own allowances.
 */
export function consumeAuthAttempt(headers: Headers, scope = "auth-attempt"): RateLimitResult {
  return byAddress(scope, trustedClientAddress(headers));
}

/**
 * The address limit, then a limit for the email across all addresses, so that
 * many addresses cannot guess one person's password together.
 *
 * Someone with many addresses could use up the email's limit, or fill the
 * limiter until every new caller shares one allowance. Where an email has signed
 * in before, its tries are therefore counted apart from strangers: still five a
 * minute for the address, but neither of those can take them away. An address
 * can thus make ten tries a minute, five of them only for emails that signed in there.
 *
 * The email is counted as typed, before Auth sees it, so an address that no one
 * has signed in from gets the same answer with or without an account. On a shared
 * address, someone who first uses up an email's limit from elsewhere can tell
 * whether that email signed in there lately: it is still let through to Auth.
 */
export function consumeSignInAttempt(headers: Headers, email: string): RateLimitResult {
  const address = trustedClientAddress(headers);
  const hashed = emailKey(email);
  if (address && isFamiliar(`${hashed} ${address}`)) return byAddress("auth-attempt-familiar", address);
  const attempt = byAddress("auth-attempt", address);
  return attempt.ok ? rateLimit(hashed, EMAIL_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS, Date.now(), "sign-in-email", MAX_EMAILS) : attempt;
}

/** Password emails to one address: one a minute, and no more in this window than keeps a sent link usable about as long as the wait. */
export const RECOVERY_MAIL_COOLDOWN_MS = 60_000;
export const RECOVERY_MAIL_LIMIT = 3;
export const RECOVERY_MAIL_WINDOW_MS = 15 * 60_000;

/**
 * Whether one more password email may go to this address, whoever asks and from wherever. The caller must give the same
 * answer either way: a refusal would tell a stranger that someone asked for this address lately.
 */
export function mayMailRecovery(email: string): boolean {
  const hashed = emailKey(email);
  const now = Date.now();
  // The cooldown first, so a double press does not use up the longer allowance.
  return rateLimit(hashed, 1, RECOVERY_MAIL_COOLDOWN_MS, now, "recovery-mail-cooldown", MAX_EMAILS).ok
    && rateLimit(hashed, RECOVERY_MAIL_LIMIT, RECOVERY_MAIL_WINDOW_MS, now, "recovery-mail", MAX_EMAILS).ok;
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
