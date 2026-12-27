import { AuthApiError } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { authAnswerCode, isSessionEnded, type AuthFailure, type VerifiedUser } from "@/lib/auth/session-http";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import { createVerifiedSessionClient } from "@/lib/supabase/server";
import { sessionCookieOptions } from "@/lib/supabase/session-cookies";
import { createStatelessAuthClient } from "./stateless-client";

/** One access token, and the person Auth says it belongs to. */
export type PinnedSession = { user: VerifiedUser; accessToken: string };
/** `ended`: there is no usable sign-in. Otherwise Auth could not say, and `error` is why. */
export type NoSession = { ended: boolean; error: AuthFailure | null };

/**
 * Auth answers with a JSON object. Anything else says nothing about a sign-in, so the client is handed a failure instead.
 * Left alone, a bare `null` makes the client reject a promise of its own that nobody listens to. The status is 500, and
 * not 502, because the client asks again after a 502 for about 25 seconds. A real 502 stays one.
 */
async function readable(response: Response): Promise<Response> {
  // A failure whose words break off is one without words. A success that does is a lost answer, and the client asks again.
  const text = await response.clone().text().catch((error: unknown) => { if (response.ok) throw error; return ""; });
  let answer: unknown = null;
  try { answer = JSON.parse(text); } catch { /* Not JSON, so not an object either. */ }
  if (typeof answer === "object" && answer !== null) return response;
  return Response.json({}, { status: response.status > 500 && response.status < 600 ? response.status : 500 });
}

/**
 * A `fetch` for one client that remembers what became of its last request: null when none was sent, 0 while no answer has
 * come, then the answer's status. Each client has its own, because the one with the cookie can renew in the background.
 */
function watched() {
  const last: { status: number | null } = { status: null };
  const send: typeof fetch = async (input, init) => {
    last.status = 0;
    const response = await readable(await fetch(input, init));
    last.status = response.status;
    return response;
  };
  /** Auth itself said no. A fault, a throttle or a timeout can carry the same words. */
  const refused = () => last.status !== null && last.status >= 400 && last.status < 500 && last.status !== 408 && last.status !== 429;
  return { last, send, refused };
}

/**
 * Reads the request's session once and pins it. The cookie is not signed: its token, refresh token and expiry can
 * belong to different people, and the Auth client decides from that expiry, on every call, whether to swap the token.
 * So the swap happens here at most once, Auth names the owner of the exact token that came out, and every later step
 * of the request sends that token and never looks at the cookie again. When Auth refuses that token itself, it may only
 * have expired behind a cookie that calls it fresh, so it is swapped once more and Auth's answer to that decides.
 *
 * Only a swapped session is written back, at once, because its old refresh token no longer works. A failure writes
 * nothing: the caller decides what becomes of the cookie. A cookie that can't be read holds no sign-in.
 *
 * The client also calls a session missing when Auth answers a renewal with nothing in it, or fails with a word that
 * sounds like it. So a sign-in counts as over only when Auth itself refused, or when there was nothing to ask it about.
 */
export async function pinSession(): Promise<PinnedSession | NoSession> {
  const renewal = watched();
  const { client, persistSessionCookies } = await createVerifiedSessionClient(renewal.send);
  const pin = async (reading: () => Promise<{ data: { session: { access_token: string } | null }; error: AuthFailure | null }>): Promise<PinnedSession | (NoSession & { tokenRefused?: boolean })> => {
    // The client returns every failure of Auth's. It throws for a cookie it can't decode or renew from, which it finds out
    // without asking.
    renewal.last.status = null;
    const read = await reading().catch((error: AuthFailure) => ({ unreadable: error }));
    const neverAsked = renewal.last.status === null;
    if ("unreadable" in read) return { ended: neverAsked, error: read.unreadable };
    if (read.error) return { ended: isSessionEnded(read.error) && (neverAsked || renewal.refused()), error: read.error };
    if (!read.data.session) return { ended: true, error: null };
    persistSessionCookies();

    const accessToken = read.data.session.access_token;
    const check = watched();
    const { data, error } = await createStatelessAuthClient(check.send).auth.getUser(accessToken);
    if (error) return { ended: isSessionEnded(error) && check.refused(), error, tokenRefused: error.code === "bad_jwt" && check.refused() };
    // The client passes on whatever object Auth sent as the user. One that names nobody proves nothing.
    if (typeof data.user.id !== "string" || data.user.id === "") return { ended: false, error: null };
    return { user: data.user, accessToken };
  };
  const session = await pin(() => client.auth.getSession());
  return "tokenRefused" in session && session.tokenRefused ? pin(() => client.auth.refreshSession()) : session;
}

/**
 * Ends sessions of the token's owner, with the owner's own token. Null only for Auth's own success: the client's
 * `auth.signOut` also reports success for 401, 403, 404 and a missing session.
 */
export async function endSessions(accessToken: string, scope: "local" | "others" | "global"): Promise<AuthFailure | null> {
  return (await createStatelessAuthClient().auth.admin.signOut(accessToken, scope)).error;
}

/**
 * Ends a session that this request opened for itself and nobody holds once it is over. It is asked to end twice at most.
 * Null when it is over, otherwise why it may still be open.
 */
export async function endOwnSession(accessToken: string): Promise<AuthFailure | null> {
  let error: AuthFailure | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    error = await endSessions(accessToken, "local").catch((thrown: AuthFailure) => thrown);
    if (error === null || isSessionEnded(error)) return null;
  }
  return error;
}

/**
 * Sets the password of the token's owner. Sent directly, because the client's `updateUser` reads the session again,
 * may swap it, and writes its cookie. The current password goes along because Auth can be set to require it here, and
 * ignores it otherwise. It is null only for a session that began with an emailed link, which Auth exempts. Throws when
 * no answer came.
 */
export async function setPassword(accessToken: string, currentPassword: string | null, password: string): Promise<AuthFailure | null> {
  const { url, publishableKey } = requireSupabasePublicConfig();
  const response = await fetch(new URL("auth/v1/user", url.endsWith("/") ? url : `${url}/`), {
    method: "PUT", cache: "no-store", redirect: "error",
    headers: {
      apikey: publishableKey, Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json", "X-Supabase-Api-Version": "2024-01-01",
    },
    body: JSON.stringify({ password, ...(currentPassword === null ? {} : { current_password: currentPassword }) }),
  });
  if (response.ok) return null;
  // The client's own class, so the failure record can name it. What Auth said stays out of it.
  return new AuthApiError("Password update refused", response.status, await authAnswerCode(response));
}

/** Removes this app's sign-in cookies from the browser, with the attributes they are written with. Asks Auth nothing. */
export async function clearSessionCookies(): Promise<void> {
  const { url, cookieName } = requireSupabasePublicConfig();
  // The Auth client's own default name, and the numbered pieces a long value is split into.
  const base = cookieName ?? `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
  const store = await cookies();
  for (const { name } of store.getAll()) {
    const rest = name.startsWith(base) ? name.slice(base.length) : null;
    if (rest !== null && /^(?:-code-verifier)?(?:\.\d+)?$/.test(rest)) store.set(name, "", { ...sessionCookieOptions(), maxAge: 0 });
  }
}
