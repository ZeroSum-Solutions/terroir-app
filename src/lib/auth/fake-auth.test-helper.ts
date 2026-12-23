import { GoTrueClient } from "@supabase/supabase-js";
import { vi } from "vitest";

/**
 * Supabase Auth as a fake `fetch`, and the browser's cookies as a map, so tests run the real Auth client and see which
 * token every request carried. The test file mocks `next/headers` with `cookies: async () => jar`.
 */
export const AUTH_URL = "http://127.0.0.1:58321";
export const PUBLIC_KEY = "synthetic-public-key";
export const COOKIE = "sb-synthetic-auth-token";

export type Person = { id: string; email: string; password: string };
export const alice: Person = { id: "00000000-0000-4000-8000-00000000000a", email: "alice@example.test", password: "alice-Secret-1" };
export const victim: Person = { id: "00000000-0000-4000-8000-00000000000b", email: "victim@example.test", password: "victim-Secret-1" };

export type Call = { what: string; token: string | null; apikey: string | null; body: Record<string, unknown> | null };
type Reply = () => Response | Promise<Response>;

/** Every request to Auth, in order. `what` reads like "PUT user" or "POST logout?scope=others". */
export const calls: Call[] = [];
/** Answers that replace the working one, by `what`. An array is used up from the front. */
export const replies = new Map<string, Reply | Reply[]>();
/** Every cookie write that reached the response. */
export const written: { name: string; value: string; maxAge?: number }[] = [];
const cookieValues = new Map<string, string>();
export const jar = {
  getAll: () => [...cookieValues].map(([name, value]) => ({ name, value })),
  set(name: string, value: string, options: { maxAge?: number } = {}) {
    written.push({ name, value, maxAge: options.maxAge });
    if (options.maxAge === 0) cookieValues.delete(name); else cookieValues.set(name, value);
  },
};

const people = [alice, victim];
let owners = new Map<string, Person>();
let issued = 0;
export const clock = { now: 0 };

export const refusal = (status: number, code?: string): Reply => () => Response.json(code ? { code, message: "refused" } : { message: "refused" }, { status, headers: { "X-Supabase-Api-Version": "2024-01-01" } });

function issue(person: Person, label: string, seconds = 3600) {
  issued += 1;
  const [access, refresh] = [`${label}-access-${issued}`, `${label}-refresh-${issued}`];
  owners.set(access, person); owners.set(refresh, person);
  return { access_token: access, refresh_token: refresh, token_type: "bearer", expires_in: seconds, expires_at: Math.floor(clock.now / 1000) + seconds, user: { id: person.id, email: person.email, aud: "authenticated" } };
}

const fakeFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  const url = new URL(String(input));
  const headers = new Headers(init.headers);
  const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, string> : null;
  const bearer = headers.get("authorization")?.replace("Bearer ", "") ?? null;
  const what = `${init.method ?? "GET"} ${url.pathname.replace("/auth/v1/", "")}${url.search}`;
  calls.push({ what, token: bearer === PUBLIC_KEY ? null : bearer, apikey: headers.get("apikey"), body });

  const replaced = replies.get(what);
  const reply = Array.isArray(replaced) ? replaced.shift() : replaced;
  if (reply) return reply();
  const owner = owners.get(bearer ?? "");
  if (what === "POST token?grant_type=password") {
    const person = people.find((one) => one.email === body?.email && one.password === body.password);
    return person ? Response.json(issue(person, "check")) : refusal(400, "invalid_credentials")();
  }
  if (what === "POST token?grant_type=refresh_token") {
    const person = owners.get(body?.refresh_token ?? "");
    return person ? Response.json(issue(person, "renewed")) : refusal(400, "refresh_token_not_found")();
  }
  if (!owner) return refusal(403, "bad_jwt")();
  return what.startsWith("POST logout") ? new Response(null, { status: 204 }) : Response.json({ id: owner.id, email: owner.email, aud: "authenticated" });
};

export function resetFakeAuth(): void {
  calls.length = 0; written.length = 0; replies.clear(); cookieValues.clear(); owners = new Map(); issued = 0;
  clock.now = Date.parse("2030-01-01T00:00:00Z");
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", AUTH_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUBLIC_KEY);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", COOKIE);
}

/** Signs in through the real client, which writes the cookie, then forgets the requests that took. */
export async function signInAs(person: Person): Promise<{ access: string; refresh: string }> {
  const { createVerifiedSessionClient } = await import("@/lib/supabase/server");
  const session = await createVerifiedSessionClient();
  const { data } = await session.client.auth.signInWithPassword({ email: person.email, password: person.password });
  session.persistSessionCookies();
  calls.length = 0; written.length = 0;
  return { access: data.session!.access_token, refresh: data.session!.refresh_token };
}

/** Makes Auth know a token that a test wrote itself. */
export const recognise = (token: string, person: Person): void => { owners.set(token, person); };

/** Changes what the unsigned cookie says, as anyone who holds the browser can. */
export function rewriteCookie(changes: { access_token?: string; refresh_token?: string; expires_at?: number }): void {
  const stored = JSON.parse(Buffer.from(cookieValues.get(COOKIE)!.replace("base64-", ""), "base64url").toString()) as object;
  cookieValues.set(COOKIE, `base64-${Buffer.from(JSON.stringify({ ...stored, ...changes })).toString("base64url")}`);
}
/** Each leaves a cookie the Auth client throws on: one it can't decode, or one due for renewal with nothing to renew from. */
export const cookieBreakers = (): (() => void)[] => {
  // The client reads the cookie a second time on its own, to announce it, and nobody catches that. The server only logs it.
  vi.spyOn(GoTrueClient.prototype as unknown as { _emitInitialSession(): Promise<void> }, "_emitInitialSession").mockResolvedValue();
  return [
    () => { cookieValues.set(COOKIE, "base64-!!!"); },
    ...["", null, 7].map((refresh) => () => rewriteCookie({ refresh_token: refresh as string, expires_at: secondsFromNow(30) })),
  ];
};
export const secondsFromNow = (seconds: number): number => Math.floor(clock.now / 1000) + seconds;
export const signedInCookie = (): boolean => cookieValues.has(COOKIE);
/** Tokens each request carried, in order, without the password check's own sign-in. */
export const sent = (): [string, string | null][] => calls.map(({ what, token }) => [what, token]);
