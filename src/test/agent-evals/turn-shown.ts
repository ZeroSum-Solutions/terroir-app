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
 * reversed flag, not the correction event id), and `screen_describe_entity`
 * lists only a described bottle's own id.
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
  screen_describe_entity: (data) => (data.kind === "bottle"
    ? { kinds: ["bottle"], keys: typeof data.id === "string" ? [`bottle ${data.id}`] : [] } : { kinds: [], keys: [] }),
};

function parsed(text: string): Row | null {
  try { return row(JSON.parse(text)); } catch { return null; }
}

/**
 * The shown-reply leg of the provenance rule: each evidence group's call
 * reached the model as a data reply in that turn (read from the last model
 * input, the reply the model answered from, never from the answer), every
 * cited ref of a kind that tool's reply can list appears in that reply, and a
 * group that dropped nothing cites every ref of those kinds the reply lists.
 */
export function shownFailures(result: TurnResult | null | undefined, modelCalls: readonly ModelInput[], where = "evidence"): string[] {
  if (result?.kind !== "answer") return [];
  const shown = (modelCalls.at(-1)?.messages ?? []).filter((message) => message.role === "tool" && message.callId !== undefined);
  const failures: string[] = [];
  for (const group of result.evidence) {
    const replies = shown.filter((message) => message.callId === group.callId).map((message) => parsed(message.text))
      .filter((reply): reply is Row => reply !== null && "data" in reply);
    if (replies.length === 0) { failures.push(`${where}.${group.callId}: the model never saw a data reply from call ${group.callId}`); continue; }
    const listings = replies.map((reply) => LISTINGS[group.tool]?.(row(reply.data)) ?? { kinds: [], keys: [] });
    const listable = new Set(listings.flatMap((listing) => listing.kinds));
    const listed = new Set(listings.flatMap((listing) => listing.keys));
    const cited = new Set(group.refs.filter((ref) => listable.has(ref.kind)).map((ref) => `${ref.kind} ${ref.id}`));
    for (const key of cited) if (!listed.has(key)) failures.push(`${where}.${group.callId}: cites ${key}, which the ${group.tool} reply the model saw does not list`);
    if (!group.trimmed && group.dropped === 0) {
      for (const key of listed) if (!cited.has(key)) failures.push(`${where}.${group.callId}: does not cite ${key}, which the ${group.tool} reply the model saw lists`);
    }
  }
  return failures;
}
