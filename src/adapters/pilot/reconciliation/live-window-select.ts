import { micros } from "@/domains/pilot/reconciliation/contract";
import { mergePackageCounts, parseInstant, type PackageCount } from "./live-window-assemble";
import { COUNT_PARTS_MAX_SPAN_MICROS, groupCountParts, type CountGroup } from "./live-window-parts";
import { lotsHeldBy, type LotReceipt } from "./live-window-receipts";
import type { PhysicalEventRow, PosObservationRow } from "./live-window-schemas";
import type { CommittedSession } from "./live-window-sessions";

/** A committed, standing count session with what it counted per wine. */
export type ExaminedSession = CommittedSession & { counts: ReadonlyMap<string, PackageCount> };

type WinePart = { session: ExaminedSession; count: PackageCount; cutoffMicros: bigint; items: ReadonlySet<string> };
export type CountSide = { count: PackageCount; cutoff: CommittedSession; sessions: CommittedSession[]; endedBy: CountGroup<WinePart>["endedBy"] };

export type WineWindow = {
  packageId: string;
  closing: CountSide;
  opening: CountSide | null;
  /** Set when there is no opening count but all stock arrived after this earlier count: it opens at zero. */
  emptyAt: CommittedSession | null;
  /** False while an older, unread session could still change the choice. */
  settled: boolean;
};

export type SelectionInput = {
  /** Newest first. */
  examined: readonly ExaminedSession[];
  /** True when no older standing session exists. */
  exhausted: boolean;
  lots: ReadonlyMap<string, LotReceipt[]>;
  activity: StockActivity;
  /** Wines last counted longer than this before the newest session are left out. */
  reportSpanMicros: bigint;
};

const ACTIVITY_KINDS = new Set(["open", "close", "pour", "waste", "undo", "move"]);
export type StockActivity = (packageId: string, after: bigint, through: bigint) => boolean;

/** Anything that changed a wine's stock, or claims to: service, moves, deliveries, reversals and POS lines. */
export function stockActivity(
  events: Iterable<PhysicalEventRow>,
  observations: readonly PosObservationRow[],
  lots: ReadonlyMap<string, LotReceipt[]>,
): StockActivity {
  const times = new Map<string, bigint[]>();
  const note = (packageId: string, at: bigint) => {
    const list = times.get(packageId);
    if (list) list.push(at);
    else times.set(packageId, [at]);
  };
  const packageByLot = new Map([...lots.values()].flat().map((lot) => [lot.lotId, lot.packageId]));
  for (const row of events) {
    const packageId = packageByLot.get(row.lot_id);
    if (packageId && ACTIVITY_KINDS.has(row.event_kind)) note(packageId, micros(parseInstant(row.occurred_at)));
  }
  for (const row of observations) note(row.package_id, micros(parseInstant(row.occurred_at)));
  for (const lot of [...lots.values()].flat()) {
    note(lot.packageId, lot.receivedMicros);
    if (lot.reversedMicros !== null) note(lot.packageId, lot.reversedMicros);
  }
  return (packageId, after, through) => (times.get(packageId) ?? []).some((at) => at > after && at <= through);
}

const itemsOf = (count: PackageCount): ReadonlySet<string> => new Set([...count.countedBottleIds, ...count.sealedByKey.keys()]);

function side(group: CountGroup<WinePart>): CountSide {
  return {
    count: mergePackageCounts(group.parts.map((part) => part.count)),
    cutoff: group.parts[0].session,
    sessions: group.parts.map((part) => part.session).reverse(),
    endedBy: group.endedBy,
  };
}

/** The newest earlier count at which the wine had no stock, because every lot arrived after it. */
function emptyBefore(sessions: readonly CommittedSession[], lots: readonly LotReceipt[], closing: CountSide) {
  const held = lotsHeldBy(lots, closing.cutoff.cutoffMicros);
  if (held.length === 0) return null;
  const earliest = held.reduce((min, lot) => (lot.receivedMicros < min ? lot.receivedMicros : min), held[0].receivedMicros);
  const firstPart = closing.sessions[0].cutoffMicros;
  return sessions.find((session) => session.cutoffMicros < earliest && session.cutoffMicros < firstPart) ?? null;
}

/**
 * Chooses each wine's own two counts: the newest count that covered it, and the count of it
 * before that. A partial newest count is not skipped in favour of an older one; the coverage
 * check refuses it, so a gap in tonight's count is never hidden behind last night's numbers.
 */
export function selectWineWindows(input: SelectionInput): WineWindow[] {
  const { examined, exhausted, lots, activity } = input;
  const newest = examined[0]?.cutoffMicros;
  const oldest = examined.at(-1)?.cutoffMicros;
  if (newest === undefined || oldest === undefined) return [];
  const byWine = new Map<string, WinePart[]>();
  for (const session of examined) {
    for (const [packageId, count] of session.counts) {
      const part = { session, count, cutoffMicros: session.cutoffMicros, items: itemsOf(count) };
      byWine.set(packageId, [...byWine.get(packageId) ?? [], part]);
    }
  }
  const out: WineWindow[] = [];
  for (const [packageId, parts] of byWine) {
    const [closingGroup, openingGroup] = groupCountParts(parts, (after, through) => activity(packageId, after, through));
    if (newest - closingGroup.parts[0].cutoffMicros > input.reportSpanMicros) continue;
    const closing = side(closingGroup);
    const opening = openingGroup ? side(openingGroup) : null;
    const emptyAt = opening ? null : emptyBefore(examined, lots.get(packageId) ?? [], closing);
    // A group is final once a later-read session can no longer join it.
    const lastGroup = opening ?? closing;
    const final = lastGroup.endedBy !== null || lastGroup.cutoff.cutoffMicros - oldest > COUNT_PARTS_MAX_SPAN_MICROS;
    out.push({ packageId, closing, opening, emptyAt, settled: exhausted || (final && (opening ?? emptyAt) !== null) });
  }
  return out.sort((a, b) => a.packageId.localeCompare(b.packageId));
}

/** One venue-wide pair the caller named exactly: no parts are joined and no other session is used. */
export function pinnedWineWindows(
  opening: ExaminedSession | undefined, closing: ExaminedSession, lots: ReadonlyMap<string, LotReceipt[]>,
): WineWindow[] {
  const only = (session: ExaminedSession, count: PackageCount): CountSide => ({ count, cutoff: session, sessions: [session], endedBy: null });
  return [...closing.counts].map(([packageId, count]) => {
    const closed = only(closing, count);
    const before = opening?.counts.get(packageId);
    return {
      packageId, closing: closed, opening: opening && before ? only(opening, before) : null,
      emptyAt: before || !opening ? null : emptyBefore([opening], lots.get(packageId) ?? [], closed), settled: true,
    };
  }).sort((a, b) => a.packageId.localeCompare(b.packageId));
}
