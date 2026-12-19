import type { ModelInput } from "@/domains/agents/model";
import type { TurnResult } from "@/domains/agents/conversation";

import { groupCall, refQuotas, type RegistryCall } from "./turn-provenance";

type Row = Record<string, unknown>;

const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map((item) => (item ?? {}) as Row) : []);
const row = (value: unknown): Row => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {});

/** The (approvalId, packageId) pairs a `catalog_search` reply lists in `wines`; none when the reply has no list. */
export function listedPairs(reply: unknown): { approvalId: string; packageId: string }[] {
  return rows(row(row(reply).data).wines).map((wine) => ({ approvalId: String(wine.approvalId), packageId: String(wine.packageId) }));
}

/**
 * How a cited ref of one kind is checked. Every cited ref, of every kind, must
 * match a ref its call returned (the registry leg, `provenanceFailures`).
 * `shown`: its key (`kind id`) must also be listed in the one reply the model
 * saw. `registry-only`: the tool's reply never lists a ref of that kind, so the
 * registry leg alone holds it.
 */
export type Check = "shown" | "registry-only";

const table = (entries: Record<string, Record<string, Check>>): ReadonlyMap<string, ReadonlyMap<string, Check>> =>
  new Map(Object.entries(entries).map(([tool, kinds]) => [tool, new Map(Object.entries(kinds))]));

/**
 * The principle: WHAT the scorer checks is a fixed property of the tool name,
 * written here in test code. Content the product returns (reply data, evidence
 * kinds, ids, flags) may only supply the keys that let a cited ref pass; it can
 * never remove, skip or relax a check.
 *
 * Every evidence kind each registry tool may put in its result, read from the
 * tool's source (docs/evals/assistant-evals.md, "Evidence table", gives the
 * line for each entry), and how a cited ref of that kind is checked. A cited
 * kind that is not listed for its tool fails, and so does a group whose tool
 * has no entry: a product that renames a kind fails until this table is
 * changed in review. Lookups go through a `Map`, so a tool named like an
 * object property (`constructor`) has no entry either.
 */
export const EVIDENCE_TABLE = table({
  catalog_search: { catalog_read: "registry-only", catalog_approval: "shown" },
  stock_on_hand: { stock_lot: "shown", bottle: "shown" },
  bottle_history: { bottle: "shown", bottle_event: "shown" },
  receiving_recent: { receipt_line: "shown", receipt_cost: "shown", receipt_reversal: "registry-only" },
  // A described bottle is shown (`kind` and `id` of the reply). A described wine's
  // bottles are the same kind and are held to the same rule: its reply lists no
  // bottle id, so a described wine with an open bottle fails (see the doc, N1).
  screen_describe_entity: {
    bottle: "shown", stock_lot: "registry-only", catalog_approval: "registry-only", stock_read: "registry-only",
    receipt_line: "registry-only", receipt_reversal: "registry-only",
  },
});

/**
 * Where each tool's reply lists the refs it shows, as `kind id` keys. A reader
 * reads the reply only to produce keys; which kinds are checked comes from
 * `EVIDENCE_TABLE` alone, and a key whose kind is not `shown` there is ignored.
 * A reply that hides a row (no id, or another kind) just lists fewer keys, so a
 * cited ref of a shown kind fails.
 */
export const REPLY_KEYS: ReadonlyMap<string, (data: Row) => string[]> = new Map<string, (data: Row) => string[]>([
  ["catalog_search", (data) => listedPairs({ data }).map((pair) => `catalog_approval ${pair.approvalId}`)],
  ["stock_on_hand", (data) => rows(data.groups).flatMap((group) =>
    (Array.isArray(group.evidenceIds) ? group.evidenceIds : []).map((id) => String(id).replace(":", " ")))],
  ["bottle_history", (data) => [...(data.bottle ? [`bottle ${String(row(data.bottle).bottleId)}`] : []),
    ...rows(data.events).map((event) => `bottle_event ${String(event.eventId)}`)]],
  ["receiving_recent", (data) => rows(data.receipts).flatMap((receipt) => [
    ...rows(receipt.lines).map((line) => `receipt_line ${String(receipt.receiptId)}:${String(line.packageId)}`),
    ...rows(receipt.costs).map((cost) => `receipt_cost ${String(cost.costId)}`)])],
  ["screen_describe_entity", (data) => (data.described === true && typeof data.id === "string" ? [`${String(data.kind)} ${data.id}`] : [])],
]);

/** What the scorer does not score yet, named in every report; each one fails closed. Nothing is pending now. */
export const PENDING: readonly string[] = [];

function parsed(text: string): Row | null {
  try { return row(JSON.parse(text)); } catch { return null; }
}

/** The tool calls and the tool replies, with a call id, in the last model input of a turn: the input the model answered from. */
function lastExchange(modelCalls: readonly ModelInput[]) {
  const last = modelCalls.at(-1)?.messages ?? [];
  const withId = (role: string) => last.filter((message) => message.role === role && message.callId !== undefined);
  return { calls: withId("assistant"), replies: withId("tool") };
}

const counts = (ids: readonly string[]) => ids.reduce((map, id) => map.set(id, (map.get(id) ?? 0) + 1), new Map<string, number>());

/**
 * Call ids are unique within a turn, a scorer invariant whatever the result:
 * in the turn's last model input (earlier inputs are cumulative snapshots and
 * are never counted across), no call id names two tool calls or two tool
 * replies, and in an answer no two evidence groups share a call id. A turn
 * that reuses one fails closed, so each group has exactly one call and one
 * reply to be checked against. A tool step that ends the turn never reaches a
 * model input and is not counted.
 */
export function callIdFailures(result: TurnResult | null | undefined, modelCalls: readonly ModelInput[], where = "evidence"): string[] {
  if (!result) return [];
  const { calls, replies } = lastExchange(modelCalls);
  const callCount = counts(calls.map((message) => message.callId!));
  const replyCount = counts(replies.map((message) => message.callId!));
  const failures = [...new Set([...callCount.keys(), ...replyCount.keys()])]
    .filter((id) => (callCount.get(id) ?? 0) > 1 || (replyCount.get(id) ?? 0) > 1)
    .map((id) => `${where}: call id ${id} reused in one turn (${callCount.get(id) ?? 0} tool calls, ${replyCount.get(id) ?? 0} tool replies)`);
  if (result.kind === "answer") {
    for (const [id, groups] of counts(result.evidence.map((group) => group.callId))) {
      if (groups > 1) failures.push(`${where}: ${groups} evidence groups share call id ${id}`);
    }
  }
  return failures;
}

/** The tool name an assistant tool-call message names, or null. */
function calledTool(text: string): string | null {
  const name = parsed(text)?.tool;
  return typeof name === "string" ? name : null;
}

const kindOf = (key: string) => key.split(" ", 1)[0];

/**
 * The shown-reply leg of the provenance rule, read from the last model input
 * of the turn (the input the model answered from, never the answer). First,
 * from the tool name alone: the group's tool has an entry in `EVIDENCE_TABLE`
 * and every kind it cites is one that tool returns. Then each evidence group
 * resolves to exactly one tool call with its call id and tool name, and exactly
 * one data reply with its call id; zero or several is a failure, never a pick.
 * Every cited ref of a `shown` kind appears in that one reply, and every key of
 * a `shown` kind the reply lists is cited when the group's registry call keeps
 * every ref (`refQuotas`, from the registry record); over the turn limit, every
 * listed key among the refs that call must keep is cited.
 */
export function shownFailures(result: TurnResult | null | undefined, modelCalls: readonly ModelInput[], registryCalls: readonly RegistryCall[],
  where = "evidence"): string[] {
  if (result?.kind !== "answer") return [];
  const { calls, replies } = lastExchange(modelCalls);
  const quotas = refQuotas(registryCalls);
  const failures: string[] = [];
  for (const group of result.evidence) {
    const at = `${where}.${group.callId}`;
    const kinds = EVIDENCE_TABLE.get(group.tool);
    if (!kinds) failures.push(`${at}: ${group.tool} has no entry in the scorer's evidence table`);
    else for (const kind of new Set(group.refs.map((ref) => ref.kind))) if (!kinds.has(kind)) failures.push(`${at}: evidence kind ${kind} is not one ${group.tool} returns`);
    const own = calls.filter((message) => message.callId === group.callId && calledTool(message.text) === group.tool).length;
    const data = replies.filter((message) => message.callId === group.callId).map((message) => parsed(message.text))
      .filter((reply): reply is Row => reply !== null && "data" in reply);
    if (own !== 1) failures.push(`${at}: the model input has ${own} ${group.tool} calls with call id ${group.callId}, not exactly one`);
    if (data.length === 0) failures.push(`${at}: the model never saw a data reply from call ${group.callId}`);
    else if (data.length > 1) failures.push(`${at}: the model saw ${data.length} data replies from call ${group.callId}, not exactly one`);
    const read = REPLY_KEYS.get(group.tool);
    if (kinds && !read) failures.push(`${at}: ${group.tool} has no reply key reader in the scorer`);
    if (!kinds || !read || own !== 1 || data.length !== 1) continue;
    const shown = (kind: string) => kinds.get(kind) === "shown";
    const listed = new Set(read(row(data[0].data)).filter((key) => shown(kindOf(key))));
    const cited = new Set(group.refs.filter((ref) => shown(ref.kind)).map((ref) => `${ref.kind} ${ref.id}`));
    for (const key of cited) if (!listed.has(key)) failures.push(`${at}: cites ${key}, which the ${group.tool} reply the model saw does not list`);
    const index = groupCall(registryCalls, group);
    const quota = index < 0 ? undefined : quotas.get(registryCalls[index]);
    const mustCite = (key: string) => quota === undefined || quota.full || quota.required.has(key);
    for (const key of listed) if (mustCite(key) && !cited.has(key)) failures.push(`${at}: does not cite ${key}, which the ${group.tool} reply the model saw lists`);
  }
  return failures;
}
