import { createHash } from "node:crypto";

import type { CustodyScope } from "@/domains/custody/contract";
import { canonicalInstant, micros } from "@/domains/pilot/reconciliation/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { buildCountLines, buildLabels, buildLotMeta, parseInstant } from "./live-window-assemble";
import { summarizePackageStatus } from "./live-window-checks";
import { COVERAGE_MESSAGES, findCoverageProblem, SPLIT_COUNT_MESSAGE } from "./live-window-coverage";
import { readRelatedEvidence, type Span } from "./live-window-evidence";
import { readCountHistory, type CountHistory } from "./live-window-history";
import { readWindowLosses } from "./live-window-losses";
import { COUNT_PARTS_MAX_SPAN_MICROS } from "./live-window-parts";
import {
  assertSameDeliveries,
  fetchCommittedSessions,
  fetchVenueRecords,
  hasAnyVenueReconciliationRows,
} from "./live-window-read";
import { buildLotReceipts, type LotReceipt } from "./live-window-receipts";
import { reconcileWindow, type WindowRun } from "./live-window-run";
import { ReconciliationReadError, type PhysicalEventRow, type RawLiveWindowData } from "./live-window-schemas";
import { pinnedWineWindows, selectWineWindows, stockActivity, type WineWindow } from "./live-window-select";
import { countedTimes } from "./live-window-siblings";
import {
  buildIncompletePackages,
  HISTORY_TOO_LONG,
  MAX_COUNT_LINES,
  MISSING_OPENING_ALL,
  MISSING_OPENING_ONE,
  MISSING_OPENING_UNCHECKED,
  NO_POS_ACCESS,
  REPORT_CUT_SHORT,
  resolveCommittedSessions,
  SAME_CUTOFF,
  TOO_MANY_LINES,
  toPackageInput,
  unavailableView,
  UNDONE_CLOSING,
  UNDONE_LIST_FULL,
  unmappedCompleteness,
  type CommittedSession,
  type LiveReconciliationView,
  type UnmappedPosCompleteness,
} from "./live-window-sessions";
import { findUncountedStock, readStockRecord, type StockRecord } from "./live-window-stock";
import {
  deliveredSinceCount,
  DELIVERY_SINCE_COUNT,
  REPORT_DELIVERY_SINCE_COUNT,
  uncountedDeliveries,
} from "./live-window-uncounted";
import { assertCountsStand, assertSameHistory, countsUsed } from "./live-window-unchanged";
import { readUndoneCounts, type UndoneCounts } from "./live-window-undone";
import type { PackageWindow, ScopedPackageReconciliation } from "./scoped-reconciliation";

export { ReconciliationReadError, type ReconciliationReadErrorCode } from "./live-window-schemas";
export type { LiveReconciliationView, UnmappedPosCompleteness };

/**
 * How far back the newest read looks for wines that tonight's count did not cover. A venue
 * that counts a section a night still sees every section, each with its own two counts. A
 * read of a named closing count reports only what was counted in that count's parts.
 */
const REPORT_SPAN_MICROS = BigInt(7 * 24 * 60 * 60) * BigInt(1_000_000);

export type LiveReconciliationParams = {
  packageId?: string;
  openingAt?: string;
  cutoff?: string;
  /** Read as of this past closing count. Must belong to the caller's own venue. */
  closingSessionId?: string;
  includePos?: boolean;
};

const byMicros = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** The first given instant before `cutoff`, or the cutoff itself: a window never opens after it closes. */
const openingBefore = (cutoff: string, ...instants: (string | undefined)[]): string =>
  instants.find((value) => value !== undefined && micros(value) < micros(cutoff)) ?? cutoff;

const earliest = (instants: readonly string[]): string | undefined =>
  [...instants].sort((a, b) => byMicros(micros(a), micros(b)))[0];

function describeWindow(wine: WineWindow): PackageWindow {
  const opening = wine.opening?.cutoff ?? wine.emptyAt;
  return {
    openingAt: opening?.cutoff ?? null,
    cutoff: wine.closing.cutoff.cutoff,
    openingBasis: wine.opening ? "count" : wine.emptyAt ? "first_delivery" : "none",
    openingSessionIds: wine.opening?.sessions.map((s) => s.sessionId) ?? [],
    closingSessionIds: wine.closing.sessions.map((s) => s.sessionId),
  };
}

/** Why this wine cannot be compared, in plain words, or null when it can. */
function refusalFor(
  wine: WineWindow, includePos: boolean, undone: UndoneCounts,
  lots: readonly LotReceipt[], events: readonly PhysicalEventRow[], stock: StockRecord | null, oldestReadMicros: bigint,
): string | null {
  if (!includePos) return NO_POS_ACCESS;
  if (!undone.complete && countsUsed(wine).some((s) => !undone.standing.has(s.sessionId))) return UNDONE_LIST_FULL;
  if (!wine.settled) return HISTORY_TOO_LONG;
  const opening = wine.opening?.cutoff ?? wine.emptyAt;
  if (!opening) {
    const hasEarlierCount = oldestReadMicros < wine.closing.sessions[0].cutoffMicros;
    return stock === null && hasEarlierCount ? MISSING_OPENING_UNCHECKED : MISSING_OPENING_ONE;
  }
  if (opening.cutoffMicros >= wine.closing.cutoff.cutoffMicros) return SAME_CUTOFF;
  // Parts with a change between them describe two moments. Comparing them would show a window of
  // minutes and hide what went missing since the count before, even when their numbers agree. An opening count
  // that ended the same way is a moment of its own: the checks below refuse it if it left stock out.
  if (wine.closing.endedBy === "activity") return SPLIT_COUNT_MESSAGE;
  if (wine.closing.count.eventIds.length > MAX_COUNT_LINES) return TOO_MANY_LINES;
  const problem = findCoverageProblem({
    opening: wine.opening?.count ?? null, closing: wine.closing.count, lots, events,
    openingMicros: opening.cutoffMicros, cutoffMicros: wine.closing.cutoff.cutoffMicros,
  });
  if (problem) return COVERAGE_MESSAGES[problem];
  // Both counts can miss the same stock and still agree, so each is held against the records.
  const missed = findUncountedStock([
    ...(wine.opening ? [{ count: wine.opening.count, atMicros: opening.cutoffMicros }] : []),
    { count: wine.closing.count, atMicros: wine.closing.cutoff.cutoffMicros },
  ], lots, stock);
  return missed && COVERAGE_MESSAGES[missed];
}

/** The pairs of counts that wines are compared between, each once. */
function comparedSpans(wines: readonly WineWindow[]): Span[] {
  const spans = new Map<string, Span>();
  for (const wine of wines) {
    const opening = (wine.opening?.cutoff ?? wine.emptyAt)?.cutoffMicros;
    const closing = wine.closing.cutoff.cutoffMicros;
    if (opening !== undefined && opening < closing) spans.set(`${opening} ${closing}`, { opening, closing });
  }
  return [...spans.values()];
}

/** Groups events by wine, so each wine's coverage check reads only its own rows. */
function eventsByPackage(raw: RawLiveWindowData, lotMeta: ReturnType<typeof buildLotMeta>) {
  const out = new Map<string, PhysicalEventRow[]>();
  for (const row of raw.events) {
    const packageId = lotMeta.get(row.lot_id)?.packageId;
    if (!packageId) continue;
    const list = out.get(packageId);
    if (list) list.push(row);
    else out.set(packageId, [row]);
  }
  return out;
}

function mergeExceptions(runs: readonly WindowRun[]) {
  const unique = new Map(runs.flatMap((run) => run.exceptions).map((ex) => [`${ex.reason}:${ex.evidenceIds.join()}`, ex]));
  return [...unique.values()].sort((a, b) => a.evidenceIds[0].localeCompare(b.evidenceIds[0]));
}

/** Pins every calculation and the counts each wine was compared between. */
function hashRuns(runs: readonly WindowRun[], rows: readonly ScopedPackageReconciliation[]): string | null {
  const hashes = runs.flatMap((run) => (run.result ? [run.result.inputSha256] : [])).sort();
  if (hashes.length === 0) return null;
  const windows = rows.map((row) => [row.packageId, row.window]);
  return createHash("sha256").update(JSON.stringify({ runs: hashes, windows })).digest("hex");
}

/**
 * Session-bound, strictly read-only live closing-shift reconciliation reader.
 * Never mutates stock or invokes write RPCs. Each wine is compared between its own newest
 * count and the count of it before that; undone counts are left out.
 */
export async function readLiveReconciliationWindow(
  client: ReceivingDb,
  scope: CustodyScope,
  params: LiveReconciliationParams = {},
  now: () => Date = () => new Date(),
): Promise<LiveReconciliationView> {
  try {
    return await readWindow(client, scope, params, now);
  } catch (error) {
    // Someone saved a record during the read. One more look usually finds the records still.
    if (!(error instanceof ReconciliationReadError) || error.code !== "reconciliation_records_changed") throw error;
    return readWindow(client, scope, params, now);
  }
}

async function readWindow(
  client: ReceivingDb, scope: CustodyScope, params: LiveReconciliationParams, now: () => Date,
): Promise<LiveReconciliationView> {
  const includePos = params.includePos ?? true;
  const packageFilter = params.packageId?.toLowerCase();
  const closingId = params.closingSessionId?.toLowerCase();
  const requestedOpening = params.openingAt ? parseInstant(params.openingAt) : undefined;
  const requestedCutoff = params.cutoff ? parseInstant(params.cutoff) : undefined;
  const windowSource: LiveReconciliationView["windowSource"] =
    requestedOpening || requestedCutoff || closingId ? "explicit_params" : "count_sessions";
  const unmappedPos = unmappedCompleteness(includePos);
  const nowIso = canonicalInstant(now().toISOString());
  const refuse = (openingAt: string, cutoff: string, reason: string) =>
    unavailableView(scope, openingAt, cutoff, includePos, windowSource, reason);

  const { sessions, reconciliations } = await fetchCommittedSessions(client, scope);
  const committed = resolveCommittedSessions(sessions, reconciliations);
  // The session read is limited to the caller's venue, so another venue's count is simply unknown here.
  if (closingId && !committed.some((s) => s.sessionId === closingId)) {
    throw new ReconciliationReadError("reconciliation_session_unknown");
  }
  if (sessions.length === 0 && !(await hasAnyVenueReconciliationRows(client, scope, includePos))) {
    return {
      status: "available", isSyntheticDemo: false, posIncluded: includePos, windowSource: "empty", unmappedPos,
      scope, openingAt: openingBefore(requestedCutoff ?? nowIso, requestedOpening), cutoff: requestedCutoff ?? nowIso,
      inputSha256: null, packages: [], unmappedCount: null, exceptions: [], result: null,
    };
  }
  if (committed.length === 0) {
    return refuse(openingBefore(requestedCutoff ?? nowIso, requestedOpening), requestedCutoff ?? nowIso,
      "No committed closing count session was found for this venue, so closing-shift reconciliation is unavailable.");
  }

  const undone = await readUndoneCounts(client, scope);
  const standing = committed.filter((s) => !undone.excluded.has(s.sessionId));
  const isRequested = (s: CommittedSession) =>
    closingId ? s.sessionId === closingId : requestedCutoff ? s.cutoffMicros === micros(requestedCutoff) : true;
  const closing = standing.filter(isRequested).at(-1);
  if (!closing) {
    const wasUndone = committed.find(isRequested);
    const cutoff = requestedCutoff ?? wasUndone?.cutoff ?? nowIso;
    return refuse(openingBefore(cutoff, requestedOpening, committed[0].cutoff), cutoff,
      wasUndone ? UNDONE_CLOSING
        : "No committed closing count session matched the requested cutoff, so expected stock and variance are unavailable.");
  }
  const candidates = standing.slice(0, standing.indexOf(closing) + 1);
  const previous = candidates.filter((s) => s.cutoffMicros < closing.cutoffMicros).at(-1);
  const pinnedOpening = requestedOpening
    ? candidates.find((s) => s.cutoffMicros === micros(requestedOpening) && s.cutoffMicros < closing.cutoffMicros)
    : undefined;

  const venue = await fetchVenueRecords(client, scope);
  const lotMeta = buildLotMeta(venue.lots);
  const lots = buildLotReceipts(venue.lots, venue.movements);
  const reportSpanMicros = closingId || requestedCutoff ? COUNT_PARTS_MAX_SPAN_MICROS : REPORT_SPAN_MICROS;
  const select = ({ examined, events, observations, exhausted }: CountHistory, stock: StockRecord | null): WineWindow[] => {
    const activity = stockActivity(events, observations, lots);
    if (requestedOpening) {
      const at = (session?: CommittedSession) => examined.find((s) => s.sessionId === session?.sessionId);
      return pinnedWineWindows(at(pinnedOpening), at(closing)!, lots, activity, stock);
    }
    return selectWineWindows({ examined, exhausted, lots, reportSpanMicros, activity, stock });
  };
  const history = await readCountHistory(client, scope, candidates, lotMeta, includePos, (soFar) => {
    if (requestedOpening) return soFar.examined.at(-1)!.cutoffMicros <= micros(requestedOpening);
    const reachedSpan = closing.cutoffMicros - soFar.examined.at(-1)!.cutoffMicros > reportSpanMicros;
    return reachedSpan && select(soFar, null).every((wine) => wine.settled);
  });
  if (pinnedOpening && !history.examined.some((s) => s.sessionId === pinnedOpening.sessionId)) {
    throw new ReconciliationReadError("reconciliation_limit_exceeded");
  }
  // Without POS access every wine is refused before its stock matters, so nothing more is read.
  const stock = includePos ? await readStockRecord(client, scope, closing.cutoff, history.events) : null;
  if (includePos) await assertSameDeliveries(client, scope, venue.movements.length);
  const wines = select(history, stock);
  const oldestReadMicros = history.examined.at(-1)!.cutoffMicros;
  const cutShort = !requestedOpening && !history.exhausted
    && closing.cutoffMicros - oldestReadMicros <= reportSpanMicros;
  const refuseRead = (reason: string) =>
    refuse(openingBefore(closing.cutoff, requestedOpening, previous?.cutoff), closing.cutoff, reason);
  if (wines.length === 0) {
    return refuseRead(cutShort ? HISTORY_TOO_LONG : "The closing count session has no counted packages in scope.");
  }

  const readFrom = history.examined.at(-1)!.cutoff;
  // Without POS access every wine is refused, so its losses are not read either.
  const losses = includePos
    ? await readWindowLosses(client, scope, { openingAt: readFrom, cutoff: closing.cutoff })
    : { writeOffs: [], comps: [] };
  const { assertEarlierSales, ...related } = await readRelatedEvidence(client, scope, { ...history, ...losses }, readFrom, includePos ? comparedSpans(wines) : []);
  if (includePos) {
    await assertSameHistory(client, scope, history, closing.cutoff);
    await assertEarlierSales();
    await assertCountsStand(client, scope, undone, wines);
  }
  const raw: RawLiveWindowData = { ...venue, ...losses, ...related };
  const labels = buildLabels(raw);
  const wineEvents = eventsByPackage(raw, lotMeta);

  const rows: ScopedPackageReconciliation[] = [];
  const pairs = new Map<string, Parameters<typeof reconcileWindow>[4]>();
  const refused: { wine: WineWindow; reason: string }[] = [];
  for (const wine of wines) {
    const reason = refusalFor(
      wine, includePos, undone, lots.get(wine.packageId) ?? [], wineEvents.get(wine.packageId) ?? [], stock, oldestReadMicros,
    );
    if (reason) {
      refused.push({ wine, reason });
      continue;
    }
    const openingAt = (wine.opening?.cutoff ?? wine.emptyAt)!.cutoff;
    const { cutoff } = wine.closing.cutoff;
    const pair = pairs.get(`${openingAt} ${cutoff}`) ?? { openingAt, cutoff, packages: [] };
    pair.packages.push(toPackageInput(wine.closing.count, wine.closing.cutoff, wine.opening?.count));
    pairs.set(`${openingAt} ${cutoff}`, pair);
  }
  const countedAt = countedTimes(wines, new Set(refused.map(({ wine }) => wine.packageId)));
  const venueWines = { lotMeta, lots, stock, countedAt };
  const everyOpeningMissing = refused.length === wines.length && refused.every((item) => item.reason === MISSING_OPENING_ONE);
  const countLines = buildCountLines(history.events);
  for (const { wine, reason } of refused) {
    const { cutoff } = wine.closing.cutoff;
    rows.push(...buildIncompletePackages(
      scope, describeWindow(wine).openingAt ?? cutoff, cutoff,
      [toPackageInput(wine.closing.count, wine.closing.cutoff)], labels, everyOpeningMissing ? MISSING_OPENING_ALL : reason, countLines,
    ));
  }
  const runs = [...pairs.values()].flatMap((pair) => reconcileWindow(scope, raw, venueWines, labels, pair));
  for (const run of runs) rows.push(...run.packages);

  const windows = new Map(wines.map((wine) => [wine.packageId, describeWindow(wine)]));
  // Counted wines stay listed for the whole report span, so a missed delivery does too, not only
  // until the next night's count. Counts older than the oldest one read cannot vouch for anything.
  const starts = wines.flatMap((wine) => (wine.opening?.cutoff ?? wine.emptyAt)?.cutoffMicros ?? []);
  if (requestedOpening && (history.exhausted || oldestReadMicros <= micros(requestedOpening))) starts.push(micros(requestedOpening));
  else {
    const spanStart = closing.cutoffMicros - reportSpanMicros;
    starts.push(requestedOpening || oldestReadMicros > spanStart ? oldestReadMicros : spanStart);
  }
  const deliveries = { lots, eventsByPackage: wineEvents, cutoff: closing.cutoff, stock };
  const uncounted = uncountedDeliveries({
    ...deliveries, examined: history.examined, lotMeta, labels,
    reported: new Set(windows.keys()), afterMicros: starts.sort(byMicros)[0],
  });
  const delivered = deliveredSinceCount(deliveries, wines);
  const allPackages = [
    ...rows.map((row) => ({
      ...row, window: windows.get(row.packageId), ...(delivered.has(row.packageId) ? { note: DELIVERY_SINCE_COUNT } : {}),
    })),
    ...uncounted,
  ]
    .sort((a, b) => a.packageId.localeCompare(b.packageId));
  const allExceptions = mergeExceptions(runs);
  const packages = packageFilter ? allPackages.filter((p) => p.packageId === packageFilter) : allPackages;
  if (packages.length === 0) {
    return refuseRead(cutShort ? HISTORY_TOO_LONG : "No closing count was found for the requested package in this window.");
  }
  const exceptions = packageFilter ? allExceptions.filter((ex) => ex.packageIds.includes(packageFilter)) : allExceptions;

  // The view's own window spans every wine shown; each row carries the exact pair it was compared between.
  const shown = packages.map((row) => row.window!);
  const first = earliest(shown.flatMap((w) => w.openingAt ?? []));
  const last = shown.map((w) => w.cutoff).sort((a, b) => byMicros(micros(a), micros(b))).at(-1)!;
  // A wine with no opening of its own falls back to the count before the closing one, never to a later time.
  const fallback = openingBefore(last, requestedOpening, previous?.cutoff);
  const summary = summarizePackageStatus(packages);
  const gaps = [
    ...(cutShort && !packageFilter ? [REPORT_CUT_SHORT] : []),
    ...(packages.some((row) => row.note) ? [REPORT_DELIVERY_SINCE_COUNT] : []),
  ];
  if (gaps.length > 0) {
    if (summary.status === "available") summary.status = "partial";
    summary.unavailableReason = [summary.unavailableReason, ...gaps].filter(Boolean).join(" ");
  }
  const reconciledShown = !packageFilter || runs.some((run) => run.result?.rows.some((row) => row.packageId === packageFilter));

  return {
    status: summary.status, isSyntheticDemo: false, posIncluded: includePos, windowSource, unmappedPos, scope,
    openingAt: first ?? fallback, cutoff: last,
    inputSha256: reconciledShown ? hashRuns(runs, allPackages) : null,
    ...(summary.unavailableReason ? { unavailableReason: summary.unavailableReason } : {}),
    packages, unmappedCount: null, exceptions,
    // One calculation has one full result. With several, or for one package only, the rows are the
    // answer: a full result would also hold the packages that were not asked for.
    result: !packageFilter && runs.length === 1 ? runs[0].result : null,
  };
}
