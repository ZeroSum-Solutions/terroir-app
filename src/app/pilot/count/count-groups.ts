import type { StockIdentity, StockWorkspace } from "@/domains/custody/stock-read";
import { countLotTargetKey } from "@/domains/custody/count-form";
import { allocateSealedCount, groupSealedLots, LOT_COUNT_LIMIT, type LotFacts } from "@/domains/custody/count-lot-groups";
import { vintageWord } from "../service/service-words";
import { countTails } from "./count-observation-fields";
import type { CountLine } from "./count-progress";

/**
 * What a person counts: an open bottle, or every sealed bottle of one package at one place.
 * It is a view over the per-lot lines, which stay the only thing saved, ticked and sent.
 */
export type CountGroupLine = CountLine & {
  /** Wine alone, for a heading, and the producer, vintage and size below it. Empty details mean stock no longer has it. */
  name: string; details: string;
  /** The saved lines behind this one, oldest delivery first when `deliveryOrderKnown`. */
  members: CountLine[]; deliveryOrderKnown: boolean;
};

export function identityDetails(identity: StockIdentity): string {
  return [identity.producerName.trim(), vintageWord(identity), `${identity.volumeMl} ml`].filter(Boolean).join(" · ");
}
/** One line of text that tells two vintages, sizes or producers of a wine apart. */
export function identityText(identity: StockIdentity): string {
  const producer = identity.producerName.trim();
  const named = !producer || identity.wineName.toLowerCase().startsWith(producer.toLowerCase());
  return [named ? identity.wineName : `${producer} ${identity.wineName}`, vintageWord(identity), `${identity.volumeMl} ml`].join(" · ");
}

export type StockFacts = { identities: ReadonlyMap<string, StockIdentity>; lots: ReadonlyMap<string, LotFacts> };
/** Current stock by lot id. Only for display and for grouping; a count keeps its own captured numbers. */
export function stockFacts(data: Pick<StockWorkspace, "bottles" | "lots">): StockFacts {
  const identities = new Map<string, StockIdentity>(data.bottles.map(row => [row.bottle.lotId, row.identity]));
  for (const lot of data.lots) identities.set(lot.lotId, lot.identity);
  const received = new Map(data.lots.map(lot => [lot.lotId, lot.receivedAt]));
  return { identities, lots: new Map([...identities].map(([lotId, identity]) => [lotId, { packageId: identity.packageId, receivedAt: received.get(lotId) }])) };
}

/** The number shown for several saved targets: their sum, or the text they share when it is no number for any of them. */
function sharedValue(members: readonly CountLine[], max: number): string {
  if (members.length === 1) return members[0].value;
  if (members.every(member => member.valid)) return String(members.reduce((sum, member) => sum + Number(member.value), 0));
  const text = members[0].value;
  // Text that would be a good total is hidden: the saved targets are not good, so it must be typed again.
  return members.every(member => member.value === text) && !(/^[0-9]{1,10}$/.test(text) && Number(text) <= max) ? text : "";
}

export function countGroupLines(lines: readonly CountLine[], bottleLots: ReadonlyMap<string, string>, facts: StockFacts): CountGroupLine[] {
  const shown = (line: CountLine, lotId: string | undefined) => {
    const identity = lotId === undefined ? undefined : facts.identities.get(lotId);
    return identity ? { wine: identityText(identity), name: identity.wineName, details: identityDetails(identity) } : { wine: line.wine, name: line.wine, details: "" };
  };
  const lots = lines.filter(line => line.kind === "lot").map(line => ({ line, lotId: line.id, custodyLocationId: line.locationId }));
  return [...lines.filter(line => line.kind === "bottle").map(line => ({ ...line, ...shown(line, bottleLots.get(line.id)), members: [line], deliveryOrderKnown: false })),
    ...groupSealedLots(lots, facts.lots).map(group => {
      const members = group.lots.map(lot => lot.line);
      // The group is addressed by its lowest lot id, so a changed delivery date never renames it.
      const first = members.reduce((a, b) => (b.id < a.id ? b : a));
      const max = LOT_COUNT_LIMIT * members.length, expected = members.reduce((sum, member) => sum + member.expected, 0);
      const valid = members.every(member => member.valid), value = sharedValue(members, max);
      return { ...first, ...shown(first, first.id), value, expected, max, valid, reviewed: members.every(member => member.reviewed),
        difference: valid ? Number(value) - expected : null, search: members.map(member => member.id).join(" "),
        members, deliveryOrderKnown: group.deliveryOrderKnown };
    })];
}

/** Shortest unique ID tails for every line in the count, so accessible names never repeat. */
export function countGroupTails(lines: readonly CountGroupLine[]): Map<string, string> {
  return countTails(lines.map(line => ({ key: line.key, name: `${line.kind} ${line.wine} at ${line.location}`, parts: line.kind === "lot" ? [line.id, line.locationId] : [line.id] })));
}

/**
 * The per-lot text to save for one typed number. Text that is no whole number in range is saved on every lot,
 * so the whole group stays blocked, after a reload too, until a good number is typed.
 */
export function sealedTargetsFor(line: CountGroupLine, value: string): Record<string, string> {
  const good = line.members.length > 1 && /^[0-9]{1,10}$/.test(value) && Number(value) <= line.max;
  const targets = good ? allocateSealedCount(line.members.map(member => member.expected), Number(value)).map(String) : line.members.map(() => value);
  return Object.fromEntries(line.members.map((member, i) => [countLotTargetKey({ lotId: member.id, custodyLocationId: member.locationId }), targets[i]]));
}
