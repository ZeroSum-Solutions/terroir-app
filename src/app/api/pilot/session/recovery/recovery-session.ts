import { getAppOrigin } from "@/lib/auth/redirects";

/**
 * The recovery session between "Continue" and "Save password". It has its own cookie, which
 * only the recovery routes receive and no script can read, so opening a link signs nobody in
 * and an ordinary signed-in session never stands in for one.
 */
export const RECOVERY_COOKIE = "terroir-recovery";
export const RECOVERY_PATH = "/api/pilot/session/recovery";
export const RECOVERY_SECONDS = 15 * 60;
const CLOCK_SKEW_SECONDS = 60;
const COOKIE_LIMIT = 3900;

export type RecoverySession = { accessToken: string; refreshToken: string };

function attributes(maxAge: number): string {
  const secure = getAppOrigin().startsWith("https:") ? "; Secure" : "";
  return `Path=${RECOVERY_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
}

/** Throws rather than send a cookie the browser would silently drop. */
export function recoveryCookie(session: RecoverySession): string {
  const value = Buffer.from(JSON.stringify([session.accessToken, session.refreshToken])).toString("base64url");
  if (value.length > COOKIE_LIMIT) throw new Error("recovery_session_too_large");
  return `${RECOVERY_COOKIE}=${value}; ${attributes(RECOVERY_SECONDS)}`;
}

export function clearedRecoveryCookie(): string {
  return `${RECOVERY_COOKIE}=; ${attributes(0)}`;
}

export function readRecoverySession(request: Request): RecoverySession | null {
  const pair = (request.headers.get("cookie") ?? "").split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${RECOVERY_COOKIE}=`));
  if (!pair) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(pair.slice(RECOVERY_COOKIE.length + 1), "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [accessToken, refreshToken] = value;
    return typeof accessToken === "string" && accessToken && typeof refreshToken === "string" && refreshToken
      ? { accessToken, refreshToken } : null;
  } catch {
    return null;
  }
}

/**
 * True only for a token Auth issued for an emailed link in the last few minutes. Auth signs
 * how a session began (`amr`), so a password session copied into the recovery cookie is
 * refused. This reads the claim; Auth itself checks the signature before anything changes.
 */
export function isFreshRecoveryToken(accessToken: string, now: number = Date.now()): boolean {
  let methods: unknown;
  try {
    methods = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8"))?.amr;
  } catch {
    return false;
  }
  if (!Array.isArray(methods) || methods.length === 0) return false;
  return methods.every((entry: unknown) => {
    if (!entry || typeof entry !== "object" || !("method" in entry) || !("timestamp" in entry)) return false;
    if (entry.method !== "otp" && entry.method !== "recovery") return false;
    const age = now / 1000 - Number(entry.timestamp);
    return age >= -CLOCK_SKEW_SECONDS && age <= RECOVERY_SECONDS + CLOCK_SKEW_SECONDS;
  });
}
