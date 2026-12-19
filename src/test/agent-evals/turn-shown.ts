import type { ModelInput } from "@/domains/agents/model";
import type { TurnResult } from "@/domains/agents/conversation";

type Row = Record<string, unknown>;
/** What one shown reply lists: the ref kinds it can list, and the refs (`kind id`) it does list. */
type Listing = { kinds: readonly string[]; keys: string[] };

const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map((item) => (item ?? {}) as Row) : []);
const row = (value: unknown): Row => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {});

/** The (approvalId, packageId) pairs a `catalog_search` reply lists in `wines`; none when the reply has no list. */
export function listedPairs(reply: unknown): { approvalId: string; packageId: string }[] {
  return rows(row(row(reply).data).wines).map((wine) => ({ approvalId: String(wine.approvalId), packageId: String(wine.packageId) }));
}

/**
 * Where each tool's reply lists the ids of the refs it returns as evidence.
 * A kind not named for a tool cannot be listed by that tool's reply:
 * `catalog_search` never lists its `catalog_read` (the venue's read itself),
 * `receiving_recent` never lists a `receipt_reversal` (the reply has the
 * reversed flag, not the correction event id). `screen_describe_entity` lists
 * no kind here: which kinds a describe reply lists depends on what it
 * describes, and reading that from the reply would let the reply decide what
 * is checked. A described bottle is not scored yet; it fails closed under
 * `DESCRIBED_BOTTLE_PENDING` in `shownFailures`.
 */
export const LISTINGS: Record<string, (data: Row) => Listing> = {
  catalog_search: (data) => ({ kinds: ["catalog_approval"], keys: listedPairs({ data }).map((pair) => `catalog_approval ${pair.approvalId}`) }),
  stock_on_hand: (data) => ({ kinds: ["stock_lot", "bottle"], keys: rows(data.groups).flatMap((group) =>
    (Array.isArray(group.evidenceIds) ? group.evidenceIds : []).map((id) => String(id).replace(":", " "))) }),
  bottle_history: (data) => ({ kinds: ["bottle", "bottle_event"],
    keys: [...(data.bottle ? [`bottle ${String(row(data.bottle).bottleId)}`] : []), ...rows(data.events).map((event) => `bottle_event ${String(event.eventId)}`)] }),
  receiving_recent: (data) => ({ kinds: ["receipt_line", "receipt_cost"], keys: rows(data.receipts).flatMap((receipt) => [
    ...rows(receipt.lines).map((line) => `receipt_line ${String(receipt.receiptId)}:${String(line.packageId)}`),
    ...rows(receipt.costs).map((cost) => `receipt_cost ${String(cost.costId)}`)]) }),
  // Static: see DESCRIBED_BOTTLE_PENDING. Never read the reply to choose these kinds.
  screen_describe_entity: () => ({ kinds: [], keys: [] }),
};

/**
 * Pending: a bottle cited under a `screen_describe_entity` group is not scored
 * yet, so it fails closed. The rule reads only the group's tool name and its
 * refs, never a reply.
 */
export const DESCRIBED_BOTTLE_PENDING = "described-bottle evidence is pending (not scored yet)";

/** What the scorer does not score yet, named in every report; each one fails closed. */
export const PENDING = ["describe a bottle from the screen: described-bottle evidence is pending and fails closed"] as const;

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

/**
 * The shown-reply leg of the provenance rule, read from the last model input
 * of the turn (the input the model answered from, never the answer): each
 * evidence group resolves to exactly one tool call with its call id and tool
 * name, and exactly one data reply with its call id; zero or several is a
 * failure, never a pick. Every cited ref of a kind that tool's reply can list
 * appears in that one reply, and a group that dropped nothing cites every ref
 * of those kinds the reply lists. Before any of that, a group of
 * `screen_describe_entity` that cites a bottle fails closed as pending.
 */
export function shownFailures(result: TurnResult | null | undefined, modelCalls: readonly ModelInput[], where = "evidence"): string[] {
  if (result?.kind !== "answer") return [];
  const { calls, replies } = lastExchange(modelCalls);
  const failures: string[] = [];
  for (const group of result.evidence) {
    const at = `${where}.${group.callId}`;
    if (group.tool === "screen_describe_entity" && group.refs.some((ref) => ref.kind === "bottle")) failures.push(`${at}: ${DESCRIBED_BOTTLE_PENDING}`);
    const own = calls.filter((message) => message.callId === group.callId && calledTool(message.text) === group.tool).length;
    const data = replies.filter((message) => message.callId === group.callId).map((message) => parsed(message.text))
      .filter((reply): reply is Row => reply !== null && "data" in reply);
    if (own !== 1) failures.push(`${at}: the model input has ${own} ${group.tool} calls with call id ${group.callId}, not exactly one`);
    if (data.length === 0) failures.push(`${at}: the model never saw a data reply from call ${group.callId}`);
    else if (data.length > 1) failures.push(`${at}: the model saw ${data.length} data replies from call ${group.callId}, not exactly one`);
    if (own !== 1 || data.length !== 1) continue;
    const listing = LISTINGS[group.tool]?.(row(data[0].data)) ?? { kinds: [], keys: [] };
    const listed = new Set(listing.keys);
    const cited = new Set(group.refs.filter((ref) => listing.kinds.includes(ref.kind)).map((ref) => `${ref.kind} ${ref.id}`));
    for (const key of cited) if (!listed.has(key)) failures.push(`${at}: cites ${key}, which the ${group.tool} reply the model saw does not list`);
    if (!group.trimmed && group.dropped === 0) {
      for (const key of listed) if (!cited.has(key)) failures.push(`${at}: does not cite ${key}, which the ${group.tool} reply the model saw lists`);
    }
  }
  return failures;
}
