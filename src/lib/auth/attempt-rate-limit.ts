import { isIP } from "node:net";
import { rateLimit, type RateLimitResult } from "@/lib/api/rate-limit";

export const AUTH_ATTEMPT_LIMIT = 5;
export const AUTH_ATTEMPT_WINDOW_MS = 60_000;

function validIp(raw: string | undefined): string | null {
  const candidate = raw?.trim();
  if (!candidate || candidate.length > 128 || isIP(candidate) === 0) return null;
  return candidate.toLowerCase();
}

function clientAddress(headers: Headers): string {
  // Prefer single-value headers overwritten by the deployment ingress/edge proxy.
  for (const header of ["x-vercel-forwarded-for", "cf-connecting-ip", "x-real-ip"]) {
    const ip = validIp(headers.get(header) ?? undefined);
    if (ip) return ip;
  }
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    // Take the rightmost valid entry (appended by the trusted edge proxy),
    // without skipping legitimate private client addresses into untrusted entries.
    const tail = forwarded.length > 2048 ? forwarded.slice(-2048) : forwarded;
    const entries = tail.split(",").slice(-16);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const ip = validIp(entries[i]);
      if (ip) return ip;
    }
  }
  return "unknown";
}

/** Each `scope` has its own allowance for an address; sign-in uses the default one. */
export function consumeAuthAttempt(headers: Headers, scope = "auth-attempt"): RateLimitResult {
  return rateLimit(
    `${scope}:${clientAddress(headers)}`,
    AUTH_ATTEMPT_LIMIT,
    AUTH_ATTEMPT_WINDOW_MS,
  );
}
