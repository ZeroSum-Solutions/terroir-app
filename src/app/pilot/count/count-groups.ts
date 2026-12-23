import type { StockIdentity, StockWorkspace } from "@/domains/custody/stock-read";
import { countLotTargetKey } from "@/domains/custody/count-form";
import { allocateSealedCount, groupSealedLots, LOT_COUNT_LIMIT, type LotFacts } from "@/domains/custody/count-lot-groups";
import { refsFor, vintageWord } from "../service/service-words";
import { countTails } from "./count-observation-fields";
import type { OutsideSeen } from "./count-outside";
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
  /** Numbers an earlier screen saved per delivery that the input alone doesn't show, in the order of `members`. */
  savedApart: boolean;
  /** Sealed bottles of the same package at the same place that current stock has and this count does not cover. */
  outside: { packages: number; deliveries: number };
  /** The packages outside this count when the number was entered or ticked, once stock says otherwise. Such a line needs a new tick. */
  outsideWas: number | null;
};

export function identityDetails(identity: StockIdentity): string {
  return [identity.producerName.trim(), vintageWord(identity), `${identity.volumeMl} ml`].filter(Boolean).join(" · ");
}
/** One line of text that tells two vintages, sizes or producers of a wine apart. */
export function identityText(identity: StockIdentity): string {
  const producer = identity.producerName.trim();
  // Only a whole word counts as naming the producer: "Val" is not in "Valpolicella".
  const rest = identity.wineName.toLowerCase().startsWith(producer.toLowerCase()) ? identity.wineName.slice(producer.length) : null;
  const named = !producer || (rest !== null && !/^[\p{L}\p{M}\p{N}]/u.test(rest));
  return [named ? identity.wineName : `${producer} ${identity.wineName}`, vintageWord(identity), `${identity.volumeMl} ml`].join(" · ");
}

type LotHere = { lotId: string; packageCount: number };
export type StockFacts = { identities: ReadonlyMap<string, StockIdentity>; lots: ReadonlyMap<string, LotFacts>;
  /** Every lot current stock has of one package at one place. */
  shelves: ReadonlyMap<string, readonly LotHere[]>;
  /** Only places that share their name with another place, by place id: the name and a short ref that tells them apart. */
  namesakes: ReadonlyMap<string, { label: string; ref: string }>;
  bottlePlaces: ReadonlyMap<string, string>;
  /** The version the ledger gives each open bottle, by bottle id, and each sealed total, by saved lot key. */
  versions: ReadonlyMap<string, number> };
const shelfKey = (packageId: string, custodyLocationId: string) => `${packageId}:${custodyLocationId}`;
function namesakePlaces(rows: readonly { custodyLocationId: string; locationLabel: string }[]): StockFacts["namesakes"] {
  const byName = new Map<string, Set<string>>();
  for (const { custodyLocationId, locationLabel } of rows) byName.set(locationLabel, (byName.get(locationLabel) ?? new Set()).add(custodyLocationId));
  return new Map([...byName].filter(([, ids]) => ids.size > 1).flatMap(([label, ids]) => { const ref = refsFor(ids); return [...ids].map(id => [id, { label, ref: ref(id) }] as const); }));
}
/** A place's name, with a short ref only when current stock has another place of that name. */
export function placeName(label: string, custodyLocationId: string | undefined, facts: StockFacts): string {
  const shared = custodyLocationId === undefined ? undefined : facts.namesakes.get(custodyLocationId);
  return shared?.label === label ? `${label} (place ref ${shared.ref})` : label;
}
/** Current stock by lot id. Only for display and for grouping; a count keeps its own captured numbers. */
export function stockFacts(data: Pick<StockWorkspace, "bottles" | "lots">): StockFacts {
  const identities = new Map<string, StockIdentity>(data.bottles.map(row => [row.bottle.lotId, row.identity]));
  for (const lot of data.lots) identities.set(lot.lotId, lot.identity);
  const shelves = new Map<string, LotHere[]>();
  for (const { lotId, packageCount, custodyLocationId, identity } of data.lots) {
    const key = shelfKey(identity.packageId, custodyLocationId), shelf = shelves.get(key);
    if (shelf) shelf.push({ lotId, packageCount }); else shelves.set(key, [{ lotId, packageCount }]);
  }
  const received = new Map(data.lots.map(lot => [lot.lotId, lot.receivedAt]));
  return { identities, shelves, namesakes: namesakePlaces([...data.bottles, ...data.lots]), bottlePlaces: new Map(data.bottles.map(row => [row.bottle.bottleId, row.custodyLocationId])),
    versions: new Map([...data.bottles.map(row => [row.bottle.bottleId, row.bottle.stateVersion] as const),
      ...data.lots.flatMap(lot => lot.postingVersion === undefined ? [] : [[countLotTargetKey(lot), lot.postingVersion] as const])]),
    lots: new Map([...identities].map(([lotId, identity]) => [lotId, { packageId: identity.packageId, receivedAt: received.get(lotId) }])) };
}

/** The number shown for several saved targets: their sum, or the text they share when it is no number for any of them. */
function sharedValue(members: readonly CountLine[], max: number): string {
  if (members.length === 1) return members[0].value;
  if (members.every(member => member.valid)) return String(members.reduce((sum, member) => sum + Number(member.value), 0));
  const text = members[0].value;
  // Text that would be a good total is hidden: the saved targets are not good, so it must be typed again.
  return members.every(member => member.value === text) && !(/^[0-9]{1,10}$/.test(text) && Number(text) <= max) ? text : "";
}

function outsideCount(packageId: string | null, custodyLocationId: string, members: readonly CountLine[], facts: StockFacts) {
  const inside = new Set(members.map(member => member.id));
  const rest = (packageId === null ? [] : facts.shelves.get(shelfKey(packageId, custodyLocationId)) ?? []).filter(lot => !inside.has(lot.lotId) && lot.packageCount > 0);
  return { packages: rest.reduce((sum, lot) => sum + lot.packageCount, 0), deliveries: rest.length };
}

/**
 * `seen` is what the ticks rest on. A sealed line whose saved tick has no amount there, or another one than stock has now,
 * needs a new tick. Null compares nothing: a count that was sent keeps the ticks it was sent with.
 */
export function countGroupLines(lines: readonly CountLine[], bottleLots: ReadonlyMap<string, string>, facts: StockFacts, seen: OutsideSeen | null = null): CountGroupLine[] {
  const shown = (line: CountLine, lotId: string | undefined) => {
    const identity = lotId === undefined ? undefined : facts.identities.get(lotId);
    const location = placeName(line.location, line.kind === "bottle" ? facts.bottlePlaces.get(line.id) : line.locationId, facts);
    return identity ? { location, wine: identityText(identity), name: identity.wineName, details: identityDetails(identity) } : { location, wine: line.wine, name: line.wine, details: "" };
  };
  const lots = lines.filter(line => line.kind === "lot").map(line => ({ line, lotId: line.id, custodyLocationId: line.locationId }));
  return [...lines.filter(line => line.kind === "bottle").map(line => ({ ...line, ...shown(line, bottleLots.get(line.id)), members: [line], deliveryOrderKnown: false, savedApart: false, outside: { packages: 0, deliveries: 0 }, outsideWas: null })),
    ...groupSealedLots(lots, facts.lots).map(group => {
      const members = group.lots.map(lot => lot.line);
      // The group is addressed by its lowest lot id, so a changed delivery date never renames it.
      const first = members.reduce((a, b) => (b.id < a.id ? b : a));
      const max = LOT_COUNT_LIMIT * members.length, expected = members.reduce((sum, member) => sum + member.expected, 0);
      const valid = members.every(member => member.valid), value = sharedValue(members, max);
      // Numbers saved one delivery at a time can hide changes behind a total that looks right, so they are compared with the spread this screen would save.
      // A lot above the limit can't be recorded here at all, and the screen says so.
      const uneven = valid && members.every(member => member.expected <= LOT_COUNT_LIMIT) && allocateSealedCount(members.map(member => member.expected), Number(value)).some((count, i) => count !== Number(members[i].value));
      const outside = outsideCount(group.packageId, group.custodyLocationId, members, facts);
      const outsideWas = members.map(member => seen?.[member.key]).find(packages => packages !== undefined && packages !== outside.packages) ?? null;
      return { ...first, ...shown(first, first.id), value, expected, max, valid, reviewed: outsideWas === null && members.every(member => member.reviewed && (seen === null || seen[member.key] !== undefined)),
        difference: valid ? Number(value) - expected : null, // Names are captured per delivery and can be corrected between two, so every one of them finds the line.
        search: members.flatMap(member => { const identity = facts.identities.get(member.id); return [member.id, member.wine, ...(identity ? [identityText(identity), identity.producerName] : [])]; }).join(" "),
        members, deliveryOrderKnown: group.deliveryOrderKnown,
        uneven, savedApart: uneven || (value === "" && members.some(member => member.value !== "")), outside, outsideWas,
        // Bottles outside this count may stand on the shelf, so such a line is never folded away as an empty one.
        nothingExpected: expected === 0 && outside.packages === 0 };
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
