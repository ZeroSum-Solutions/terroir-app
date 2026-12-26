import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";

import { sessionCookieOptions } from "@/lib/supabase/session-cookies";
import { AGE_COOKIE_DAYS, AGE_RULE } from "./age-contract";

const AGE_COOKIE = "terroir-age";
const MAX_AGE = AGE_COOKIE_DAYS * 24 * 60 * 60;

/** Null when the server has no usable secret: then no cookie is written and none counts. */
function sign(payload: string): string | null {
  const secret = process.env.TERROIR_AGE_COOKIE_SECRET?.trim() ?? "";
  return secret.length < 32 ? null : createHmac("sha256", secret).update(`${AGE_COOKIE}:${payload}`).digest("base64url");
}

/** Keeps a yes in this browser: the rule and the last day, signed, and nothing about the person. False when it can't. */
export function setAgeCookie(response: NextResponse): boolean {
  const payload = `${AGE_RULE.version}.${Math.floor(Date.now() / 1000) + MAX_AGE}`;
  const signature = sign(payload);
  if (signature === null) return false;
  response.cookies.set(AGE_COOKIE, `${payload}.${signature}`, { ...sessionCookieOptions(), maxAge: MAX_AGE });
  return true;
}

/** True for a cookie this server signed, under today's rule, before its last day. */
export function hasAgeCookie(request: Request): boolean {
  const value = new NextRequest(request.url, { headers: request.headers }).cookies.get(AGE_COOKIE)?.value ?? "";
  const [, version, lastDay, signature] = /^([a-z0-9-]{1,40})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value) ?? [];
  if (version !== AGE_RULE.version || Number(lastDay) * 1000 <= Date.now()) return false;
  const expected = sign(`${version}.${lastDay}`);
  return expected !== null && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
