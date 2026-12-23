import { getAppOrigin } from "@/lib/auth/redirects";

import { RECOVERY_SECONDS } from "./recovery-messages";

/**
 * The recovery session between "Continue" and "Save password". It has its own cookie, which
 * no script can read, so opening a link signs nobody in and an ordinary signed-in session
 * never stands in for one. Sign-in and sign-out receive it too, only to end it.
 */
export const RECOVERY_COOKIE = "terroir-recovery";
export const RECOVERY_PATH = "/api/pilot/session";
const CLOCK_SKEW_SECONDS = 60;
/** The Auth client renews a session this close to its end (90 seconds) by itself; this route must never renew one. */
const MIN_LIFE_SECONDS = 120;
const COOKIE_LIMIT = 3900;

function attributes(maxAge: number): string {
  const secure = getAppOrigin().startsWith("https:") ? "; Secure" : "";
  return `Path=${RECOVERY_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
}

/**
 * Holds the access token alone. With no refresh token to read, the password route cannot be
 * made to trade one for some other session. Throws rather than send a cookie the browser
 * would silently drop.
 */
export function recoveryCookie(accessToken: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(accessToken)) throw new Error("recovery_token_unreadable");
  if (accessToken.length > COOKIE_LIMIT) throw new Error("recovery_session_too_large");
  return `${RECOVERY_COOKIE}=${accessToken}; ${attributes(RECOVERY_SECONDS)}`;
}

/**
 * The past date is needed as well: when a route has also changed cookies through `next/headers`,
 * Next writes this header again and leaves out a Max-Age of zero, and the cookie would stay.
 */
export function clearedRecoveryCookie(): string {
  return `${RECOVERY_COOKIE}=; ${attributes(0)}; Expires=${new Date(0).toUTCString()}`;
}

/** Every cookie on the request, in order. */
export function requestCookies(request: Request): { name: string; value: string }[] {
  return (request.headers.get("cookie") ?? "").split(";").flatMap((part) => {
    const at = part.indexOf("=");
    return at < 1 ? [] : [{ name: part.slice(0, at).trim(), value: part.slice(at + 1).trim() }];
  });
}

export function readRecoveryToken(request: Request): string | null {
  return requestCookies(request).find(({ name }) => name === RECOVERY_COOKIE)?.value || null;
}

const TOKEN_PART = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;

function tokenPart(part: string): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(part, "base64url")));
}

/**
 * What the token says about itself. Anyone can write such a token: only Auth can say that it is
 * real. The whole token must read as one, header included, because the Auth client throws on
 * one that does not, and that would look like an outage.
 */
function claims(accessToken: string): Record<string, unknown> | null {
  try {
    const parts = accessToken.split(".");
    if (parts.length !== 3 || !parts.every((part) => TOKEN_PART.test(part))) return null;
    tokenPart(parts[0]);
    const value = tokenPart(parts[1]);
    return value && typeof value === "object" ? { ...value } : null;
  } catch {
    return null;
  }
}

export const readsAsToken = (value: string): boolean => claims(value) !== null;

/** For display only. */
export function recoveryEmail(accessToken: string): string | null {
  const email = claims(accessToken)?.email;
  return typeof email === "string" && email ? email : null;
}

/** How long the page may still offer the form. For display only: the cookie and `isFreshRecoveryToken` are the limits. */
export function recoverySecondsLeft(accessToken: string, now: number = Date.now()): number {
  const methods = claims(accessToken)?.amr;
  const begun = Array.isArray(methods) ? Math.min(...methods.map((entry: { timestamp?: unknown }) => Number(entry?.timestamp))) : NaN;
  const left = Math.floor(begun + RECOVERY_SECONDS - now / 1000);
  return Number.isFinite(left) ? Math.min(Math.max(left, 0), RECOVERY_SECONDS) : 0;
}

/**
 * True for a token that says it began with an emailed link in the last few minutes and has
 * time left. Auth writes how a session began (`amr`, "otp" for an emailed link), so a password session copied into the
 * recovery cookie is refused. This reads unproven claims: the password route must also have
 * Auth accept this exact token, and must change the password with no other.
 */
export function isFreshRecoveryToken(accessToken: string, now: number = Date.now()): boolean {
  const { amr: methods, exp } = claims(accessToken) ?? {};
  if (typeof exp !== "number" || exp - now / 1000 < MIN_LIFE_SECONDS) return false;
  if (!Array.isArray(methods) || methods.length === 0) return false;
  return methods.every((entry: unknown) => {
    if (!entry || typeof entry !== "object" || !("method" in entry) || !("timestamp" in entry)) return false;
    if (entry.method !== "otp" && entry.method !== "recovery") return false;
    const age = now / 1000 - Number(entry.timestamp);
    return age >= -CLOCK_SKEW_SECONDS && age <= RECOVERY_SECONDS + CLOCK_SKEW_SECONDS;
  });
}
