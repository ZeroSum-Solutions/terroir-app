import { bottle, bottleRecord, catalogEntry, id, identity, lot, receiptLine, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "./demo-conversation.test-helper";
import { handleVarianceStep } from "./variance";

/** "Alpha, Chablis, 2020, 750, bottle, Bar, 6": producer, wine, vintage, ml, container, place, how many are sealed. "300 ml" there is one open bottle. */
export type Row = string;
type Kind = "bottle" | "can" | "keg" | "bag_in_box";

/** The stock, the wine list and a delivery a day ago of every wine, from plain rows. The same wine in two rows is one wine. */
export function world(rows: readonly Row[]) {
  const wines = new Map<string, ReturnType<typeof identity> & { packageKind: Kind }>(), places = new Map<string, number>(), names = new Map<string, string>();
  const data = { stock: { lots: [], bottles: [] }, bottles: [], catalog: [], receipts: [] } as Required<Pick<FakeData, "bottles" | "catalog" | "receipts">> & { stock: { lots: ReturnType<typeof lot>[]; bottles: ReturnType<typeof bottle>[] } };
  for (const [at, row] of rows.entries()) {
    const [producerName, wineName, year, size, kind, place, amount] = row.split(", "), key = [producerName, wineName, year, size, kind].join(", ");
    if (!wines.has(key)) {
      const n = wines.size + 1, one = { ...identity(n, { producerName, wineName, vintageYear: Number(year), volumeMl: Number(size) }), packageKind: kind as Kind };
      wines.set(key, one);
      names.set(one.packageId, key);
      data.catalog.push(catalogEntry(n, one));
      data.receipts.push(receiptLine(n, n, 12, "2026-06-14T09:00:00.000Z", { ...one }));
    }
    if (!places.has(place)) places.set(place, places.size + 1);
    const wine = wines.get(key)!, where = places.get(place)!, open = / ml$/.test(amount);
    const more = { locationLabel: place, packageKind: wine.packageKind };
    // An open bottle was sealed in a delivery once, and none of that is left.
    if (open) data.stock.lots.push(lot(at + 1, where, 0, wine, more));
    if (open) data.stock.bottles.push(bottle(at + 1, at + 1, where, "open", Number.parseInt(amount, 10), wine, more));
    if (open) data.bottles.push(bottleRecord({ bottleId: id(501 + at), lotId: id(301 + at), wineId: wine.wineId, remainingMl: Number.parseInt(amount, 10), place: { locationId: id(400 + where), label: place }, identity: wine }));
    else data.stock.lots.push(lot(at + 1, where, Number(amount), wine, more));
    names.set(open ? id(501 + at) : `${id(301 + at)}@${id(400 + where)}`, `${key} @ ${place}`);
  }
  return { data, names };
}

export type Entity = { kind: "wine" | "package" | "bottle"; id: string };

/** Says each message. Every card is one line that holds all of it, with the number of the message that made it. */
export async function sayTable(rows: readonly Row[], messages: readonly string[], entity?: Entity) {
  const { data, names } = world(rows), chat = guidedConversation(data), cards: string[] = [];
  let last = "";
  for (const [at, message] of messages.entries()) {
    const before = [chat.counts.length, chat.receives.length];
    last = (await chat.say(message, entity ? { entity } : {})).text;
    for (const { items } of chat.counts.slice(before[0])) {
      cards.push(`${at + 1}: count ${items.map((item) => (item.kind === "sealed"
        ? `${item.countedPackages} ${names.get(`${item.lotId}@${item.custodyLocationId}`)}` : `${item.countedRemainingMl} ml ${names.get(item.bottleId)}`)).join(" + ")}`);
    }
    for (const { payload } of chat.receives.slice(before[1])) {
      const sent = payload as { packageId: string; packageCount: string; sourceRef: string };
      cards.push(`${at + 1}: receive ${sent.packageCount} ${names.get(sent.packageId)}${sent.sourceRef === "Ask Terroir" ? "" : ` ref ${sent.sourceRef}`}`);
    }
  }
  return { cards, last };
}

/** "Alpha, Cuvée A, 2021, 750, -100": producer, wine, vintage, ml, and how much the count differs. */
export function sayShort(rows: readonly string[], text: string, onPage?: number): string {
  const packages = rows.map((row, at) => {
    const [producer, name, year, size, gap] = row.split(", "), volume = Number(size), varianceMl = Number(gap);
    return { status: "available", packageId: id(201 + at), wineId: id(101 + at), label: `${producer} · ${name} · ${year} · ${size} ml`, vintageYear: Number(year), packageVolumeMl: volume, openingMl: volume, expectedMl: volume,
      countedMl: volume + varianceMl, varianceMl, attributedMl: 0, unexplainedMl: varianceMl, linkedCount: 0, candidates: [], citations: [] };
  });
  const data = { status: "available", posIncluded: true, openingAt: "2026-12-22T01:00:00.000Z", cutoff: "2026-12-22T02:00:00.000Z", unmappedCount: 0, packages, topCitations: [] };
  const step = handleVarianceStep({
    context: { version: 1, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog", "can_reconcile_pos"], grantRevision: "g" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/count", ...(onPage === undefined ? {} : { entity: { kind: "package", id: id(201 + onPage) } }) },
      conversation: { id: id(12), turn: 1 }, limits: { maxToolCalls: 6, maxRows: 50, canSeeCost: false }, policyRevision: "p" },
    tools: [{ name: "explain_variance", description: "variance", inputJsonSchema: {} }],
    messages: [{ role: "user", text }, { role: "assistant", callId: "v", text: JSON.stringify({ tool: "explain_variance", input: {} }) }, { role: "tool", callId: "v", text: JSON.stringify({ data, truncated: false }) }],
  });
  return step.kind === "say" ? step.text : `asked for ${step.kind}`;
}
