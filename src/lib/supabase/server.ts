import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { cookies } from "next/headers";
import { z } from "zod";
import type { Database } from "@/types/database";
import { authAnswerCode, isSessionEnded } from "@/lib/auth/session-http";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import { sessionCookieOptions } from "@/lib/supabase/session-cookies";

/**
 * Server-side Supabase client for Server Components, Server Actions,
 * and Route Handlers. Creates a fresh client per request.
 *
 * Candidate pages read authenticated data through Route Handlers, where setAll
 * forwards refresh cookies to the response. Read-only Server Components cannot
 * persist refreshed cookies; this candidate's proxy does not refresh sessions.
 */
type SessionCookie = { name: string; value: string; options: CookieOptions };

const renewal = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});

/**
 * The Auth client drops its session for almost any renewal that fails, whoever answered it, and would then delete the
 * sign-in cookie of someone who is still signed in. This notes whether the last renewal failed without Auth's own word
 * that the sign-in is over.
 */
function watchRenewals(send: typeof fetch) {
  let undecided = false;
  const transport: typeof fetch = async (input, init) => {
    if (!/\/auth\/v1\/token\?grant_type=refresh_token$/.test(input instanceof Request ? input.url : String(input))) return send(input, init);
    undecided = true;
    const response = await send(input, init);
    if (response.ok) {
      // Auth JS treats {} as a missing session and rejects an internal promise on null.
      // Report a service failure without retrying a possibly rotated refresh token.
      const body: unknown = await response.clone().json().catch(() => null);
      if (!renewal.safeParse(body).success) {
        return Response.json({ message: "Invalid session renewal" }, { status: 500 });
      }
      undecided = false;
    } else {
      undecided = !isSessionEnded({ status: response.status, code: await authAnswerCode(response.clone()) });
    }
    return response;
  };
  return { transport, undecided: () => undecided };
}

async function createCookieClient(deferWrites: boolean, given?: typeof fetch) {
  const cookieStore = await cookies();
  const config = requireSupabasePublicConfig();

  const { transport, undecided } = watchRenewals((input, init) => (given ?? fetch)(input, init));

  const pending = new Map<string, SessionCookie>();
  const apply = (items: SessionCookie[]) => {
    items.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
  };
  const client = createServerClient<Database>(
    config.url,
    config.publishableKey,
    {
      cookieOptions: sessionCookieOptions(config.cookieName),
      ...(transport ? { global: { fetch: transport } } : {}),
      cookies: {
        getAll() {
          const current = new Map(cookieStore.getAll().map((item) => [item.name, item]));
          pending.forEach((item) => current.set(item.name, item));
          return [...current.values()];
        },
        setAll(changes) {
          const cookiesToSet = undecided() ? changes.filter(({ options }) => options.maxAge !== 0) : changes;
          try {
            if (deferWrites) {
              cookiesToSet.forEach((item) => pending.set(item.name, item));
            } else apply(cookiesToSet);
          } catch {
            // Called from a Server Component — cookie writes are not allowed
            // here. Candidate auth reads must use a writable Route Handler.
          }
        },
      },
    },
  );
  return {
    client,
    persistSessionCookies() {
      apply([...pending.values()]);
      pending.clear();
    },
  };
}

export async function createClient() {
  return (await createCookieClient(false)).client;
}

/**
 * The caller's own session over a narrowed transport. Used for clients that
 * must reach fewer endpoints than the person they act for (see
 * src/adapters/agents/proposal-only-client.ts).
 */
export async function createClientWithTransport(transport: typeof fetch) {
  return (await createCookieClient(false, transport)).client;
}

/** Sign-in cookies reach the response only after remote identity verification. `send` stands in for `fetch`. */
export async function createVerifiedSessionClient(send?: typeof fetch) {
  return createCookieClient(true, send);
}
