import type { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { myMembershipSchema, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { pinSession } from "@/lib/auth/pinned-session";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import type { FailureCode } from "@/lib/observability/failure-codes";
import { noteFailure } from "@/lib/observability/note-failure";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { AGE_NEEDED, AGE_RULE, type AgeStanding } from "./age-contract";
import { hasAgeCookie } from "./age-cookie";
import { NO_STORE, pilotJson } from "./scope-context";

/** The codes a lane's function raises on purpose, with the status and words of the lane's `port.ts`. Any other fault is a 503. */
type Refusals = Readonly<Record<string, { status: number; message: string }>>;
type Answer<T> = Promise<{ value: T } | Response>;
type Read<Name extends string> = <T>(name: Name, args: Record<string, unknown>, schema: z.ZodType<T>, refusals?: Refusals) => Answer<T>;

/** A signed-in account that Auth has verified, with a read under its own token. */
export type AccountReader = { accountId: string; read: Read<string> };

export type ConsumerReader = {
  /**
   * The signed-in account, whether it has joined or not. It is for the person's own things and for telling a screen who is
   * signed in. What other people wrote comes from `member` or `readPublic`.
   */
  account: AccountReader | null;
  /**
   * The same account once it has joined, and null for anyone else. Someone may have blocked this person, and only the
   * lane's signed-in function knows. So where the lane has one, a member is answered from it and never from `readPublic`.
   */
  member: AccountReader | null;
  /** Calls one `public_*` function with the server's own key. That key skips row security: the function decides what anyone may see. */
  readPublic: Read<`public_${string}`>;
};
type Standing = Omit<ConsumerReader, "readPublic"> & Pick<AgeStanding, "confirmedBy">;

const AGE_WORDS = `Confirm that you are ${AGE_RULE.minimumAge} or older to see this.`;
/**
 * Where the reader's own account stands. Any lane's signed-in function may raise these, so no lane has to list them. A lane's
 * table may hold them too, with words about something that was not saved: for a read, these words are the right ones.
 */
const STANDING: Refusals = {
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: { status: 403, message: AGE_WORDS },
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off." },
};
/** The client puts the name into an address. A name built from request text could otherwise lead to a table, or to Auth. */
const FUNCTION_NAME = /^[a-z][a-z0-9_]*$/u;
/** The server's own key may call every function there is. So with it only these names pass, whatever a cast made of the type. */
const PUBLIC_NAME = /^public_[a-z0-9_]+$/u;

function unavailable(error: unknown, code: FailureCode | null = null): Response {
  noteFailure(error, code);
  return pilotJson("We can't show this right now. Try again in a moment.", 503);
}

/** With `token`, the function runs as that token's owner. Without one it runs on the server's own key. */
function readWith<Name extends string>(open: () => ReceivingDb | null, token?: string): Read<Name> {
  return async (name, args, schema, lane = {}) => {
    const refusals = { ...lane, ...STANDING };
    try {
      if (!(token === undefined ? PUBLIC_NAME : FUNCTION_NAME).test(name)) return unavailable(new TypeError("Not a function name."));
      const client = open();
      if (!client) return unavailable(null, "PUBLIC_READ_NOT_CONFIGURED");
      const call = client.rpc(name, args);
      const { data, error } = await (token === undefined ? call : call.setHeader("Authorization", `Bearer ${token}`));
      if (error) {
        const code = error.message.trim();
        return Object.hasOwn(refusals, code)
          ? Response.json({ code, message: refusals[code].message }, { status: refusals[code].status, headers: NO_STORE }) : unavailable(error);
      }
      const parsed = schema.safeParse(data);
      return parsed.success ? { value: parsed.data } : unavailable(parsed.error, "DATA_SHAPE_INVALID");
    } catch (error) {
      return unavailable(error);
    }
  };
}

const readPublic: ConsumerReader["readPublic"] = readWith(createServiceRoleClient);

const accountReader = ({ user, accessToken }: { user: { id: string }; accessToken: string }): AccountReader =>
  ({ accountId: user.id, read: readWith(createStatelessAuthClient, accessToken) });

/**
 * Who is reading, and whose answer about age counts. A session cookie proves nothing by itself, so Auth names its owner
 * and the database says whether that person has joined. A visitor without one costs neither call. When Auth or the
 * database can't say, the answer is 503 and never "a visitor", because that would let a blocked member read as one.
 */
async function whoReads(request: Request, { beforeMembers = false } = {}): Promise<Standing | Response> {
  try {
    const browser = hasAgeCookie(request) ? "browser" as const : null;
    const session = await pinSession();
    if (!("user" in session)) return session.ended ? { account: null, member: null, confirmedBy: browser } : unavailable(session.error);
    const account = accountReader(session);
    const own: ReceivingDb = createStatelessAuthClient();
    const { data, error } = await own.rpc("read_my_membership").setHeader("Authorization", `Bearer ${session.accessToken}`);
    if (error && (error.message.trim() === "SETUP_ACTOR_DISABLED" || (beforeMembers && error.code === "PGRST202"))) return { account, member: null, confirmedBy: browser };
    if (error) return unavailable(error);
    const mine = myMembershipSchema.safeParse(data);
    if (!mine.success || mine.data.accountId !== account.accountId) return unavailable(mine.error ?? null, "DATA_SHAPE_INVALID");
    if (mine.data.state === "not_joined") return { account, member: null, confirmedBy: browser };
    return { account, member: account, confirmedBy: mine.data.ageConfirmed ? "account" : browser };
  } catch (error) {
    return unavailable(error);
  }
}

/**
 * For `GET /api/pilot/age` alone, which shows nothing that anyone wrote. Until the member tables are there, a database without
 * `read_my_membership` means that nobody has joined. Every other caller answers 503 to that, because a database that has
 * only lost sight of the function for a moment would make a blocked member a visitor. Goes with the first slice after 0198.
 */
export async function ageStanding(request: Request): Promise<Standing | Response> {
  return whoReads(request, { beforeMembers: true });
}

/**
 * For a view that only a signed-in person may read. It never asks for their age: their own lists need no answer, and where
 * only members may read, the lane's own function refuses with PEOPLE_NOT_JOINED or PEOPLE_AGE_NEEDED before anything else.
 * Only a route handler may call this or `openConsumerReader`, because both can renew the session cookie.
 */
export async function openAccountReader(): Promise<AccountReader | Response> {
  try {
    const session = await pinSession();
    if ("user" in session) return accountReader(session);
    return session.ended ? pilotJson("Sign in again to continue.", 401) : unavailable(session.error);
  } catch (error) {
    return unavailable(error);
  }
}

/**
 * For a view that signed-out people may read too, and the one way to a `public_*` function. The route calls it before
 * anything else it does with the request, apart from reading which view is asked for, and returns the Response if it gets one.
 */
export async function openConsumerReader(request: Request): Promise<ConsumerReader | Response> {
  const standing = await whoReads(request);
  return standing instanceof Response ? standing : afterAge(standing);
}

function afterAge({ account, member, confirmedBy }: Standing): ConsumerReader | Response {
  // A member's answer is kept with their account, as the lanes' signed-in functions also require. A visitor's cookie never counts for them.
  if (confirmedBy === "account" || (confirmedBy === "browser" && !member)) return { account, member, readPublic };
  return Response.json({ code: member ? "PEOPLE_AGE_NEEDED" : AGE_NEEDED, message: AGE_WORDS }, { status: 403, headers: NO_STORE });
}

/**
 * For one thing by id that may be the person's own, such as a photo or a profile. Their own needs no age answer, and their
 * photos stay theirs after they close their profile. So a signed-in person is answered by `own`, the lane's signed-in
 * function, which looks at that first. A visitor, and an account that has not joined or is turned off, goes on to
 * `everyone`, after the same age check as in `openConsumerReader`. Someone who turns out to have joined by then does not:
 * only `own` knows who blocked them.
 */
export async function readOwnFirst<T>(request: Request, own: (account: AccountReader) => Answer<T>, everyone: (reader: ConsumerReader) => Answer<T>): Answer<T> {
  const account = await openAccountReader();
  if (!(account instanceof Response)) {
    const answer = await own(account);
    if (!(answer instanceof Response) || !(await readsAsVisitor(answer))) return answer;
  } else if (account.status !== 401) return account;
  const standing = await whoReads(request);
  if (standing instanceof Response) return standing;
  if (standing.member) return own(standing.member);
  const reader = afterAge(standing);
  return reader instanceof Response ? reader : everyone(reader);
}

async function readsAsVisitor(refused: Response): Promise<boolean> {
  if (refused.status !== 403) return false;
  const { code } = await refused.clone().json() as { code?: unknown };
  return code === "PEOPLE_NOT_JOINED" || code === "SETUP_ACTOR_DISABLED";
}
