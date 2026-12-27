import { z } from "zod";

import { SAFETY_REFUSALS, SAFETY_VIEWS, safetyViewAnswerSchema } from "@/domains/pilot/safety/port";
import { notReady } from "@/lib/pilot/not-ready";
import { openAccountReader, type AccountReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { closed, refuse, words } from "./safety-answers";

const NOT_SHOWN = "We can't show this right now. Try again in a moment.";
/** The same refusal as for a command, without its words about saving. */
const INVALID = { status: SAFETY_REFUSALS.SAFETY_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const REFUSALS = { ...SAFETY_REFUSALS, SAFETY_REQUEST_INVALID: INVALID };

/** The views that work now. The others have no function in the database yet. */
const querySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("relation"), memberId: z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/) }),
  z.strictObject({ view: z.enum(["blocks", "mutes"]), after: z.string().min(1).max(200).optional() }),
]);
type Query = z.infer<typeof querySchema>;
const isConnected = (view: string) => view === "relation" || view === "blocks" || view === "mutes";

/** What this person did, never what someone did to them. An answer for another account, view or person is no answer. */
function readOwn({ accountId, read }: AccountReader, query: Query) {
  if (query.view === "relation") {
    const schema = safetyViewAnswerSchema("relation").refine((answer) => answer.accountId === accountId && answer.body.memberId === query.memberId);
    return read("read_member_contact", { p_member_id: query.memberId }, schema, REFUSALS);
  }
  const schema = safetyViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
  return read("read_held_members", { p_view: query.view, p_after: query.after ?? null }, schema, REFUSALS);
}

/** GET /api/pilot/safety. */
export async function readSafety(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const view = asked.get("view") ?? "";
  if (Object.hasOwn(SAFETY_VIEWS, view) && !isConnected(view)) return notReady();
  const { data: query } = querySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return words("SAFETY_REQUEST_INVALID", INVALID.message, INVALID.status);
  const early = await closed(NOT_SHOWN);
  if (early) return early;
  const account = await openAccountReader();
  // The screen looks at the sign-in again only when the refusal has this name, which the shared reader doesn't give.
  if (account instanceof Response) return account.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : account;
  const answer = await readOwn(account, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
