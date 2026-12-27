import { z } from "zod";

import { reportableKindSchema, SAFETY_REFUSALS, safetyViewAnswerSchema } from "@/domains/pilot/safety/port";
import { openAccountReader, type AccountReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { closed, refuse } from "./safety-answers";

const NOT_SHOWN = "We can't show this right now. Try again in a moment.";

const id = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const after = z.string().min(1).max(200).optional();
/** A read as `safetyQueryUrl` writes it. */
const querySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("standing") }),
  z.strictObject({ view: z.literal("relation"), memberId: id }),
  z.strictObject({ view: z.enum(["blocks", "mutes"]), after }),
  z.strictObject({ view: z.enum(["reports", "notices"]), after }),
  z.strictObject({ view: z.literal("desk"), state: z.enum(["open", "decided"]), after }),
  // The page mark of a case is the number of its last report.
  z.strictObject({ view: z.literal("case"), kind: reportableKindSchema, id, after: z.string().regex(/^[1-9][0-9]{0,8}$/).optional() }),
]);
type Query = z.infer<typeof querySchema>;

/** The query's database function, and what it takes. Each one asks by itself who may read. */
function callFor(query: Query): [name: string, args: Record<string, unknown>] {
  switch (query.view) {
    case "standing": return ["read_my_standing", {}];
    case "relation": return ["read_member_contact", { p_member_id: query.memberId }];
    case "blocks": case "mutes": return ["read_held_members", { p_view: query.view, p_after: query.after ?? null }];
    case "reports": return ["read_my_reports", { p_after: query.after ?? null }];
    case "notices": return ["read_my_notices", { p_after: query.after ?? null }];
    case "desk": return ["read_case_desk", { p_state: query.state, p_after: query.after ?? null }];
    case "case": return ["read_case", { p_kind: query.kind, p_item: query.id, p_after: query.after ?? null }];
  }
}

/** An answer for another account, view, person or case is no answer. */
function answerFor(query: Query, accountId: string) {
  if (query.view === "relation") return safetyViewAnswerSchema("relation").refine((answer) => answer.accountId === accountId && answer.body.memberId === query.memberId);
  if (query.view === "case") {
    return safetyViewAnswerSchema("case").refine(({ body: { item }, ...answer }) => answer.accountId === accountId && item.kind === query.kind && item.id === query.id);
  }
  return safetyViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
}

function readOwn({ accountId, read }: AccountReader, query: Query): Promise<{ value: unknown } | Response> {
  const [name, args] = callFor(query);
  return read<unknown>(name, args, answerFor(query, accountId), SAFETY_REFUSALS);
}

/** GET /api/pilot/safety. */
export async function readSafety(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = querySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.keys(query).length) return refuse("SAFETY_REQUEST_INVALID");
  const early = await closed(NOT_SHOWN);
  if (early) return early;
  const account = await openAccountReader();
  if (account instanceof Response) return account;
  const answer = await readOwn(account, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
