"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import type { CustodyScope } from "@/domains/custody/contract";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { PressButton } from "@/components/terroir-ui/press-button";
import { OperationRecovery } from "../service/operation-recovery";
import { scopeQuery } from "../service/physical-client-api";
import { plural } from "../service/service-words";
import { AccessNote } from "../service/venue-access";
import { CountRecentStrip } from "./count-fast-entry-controls";
import type { CountGroupLine } from "./count-groups";
import { CountLineCard } from "./count-lines";
import { ArchiveBlockedPanel, ConflictingObservations, FrozenAttemptPanel, PlanBehindPanel, RefusedNumbers, SentCountPanel } from "./count-recovery-panels";
import { COUNT_HEADING_ID, CountProgressPanel, CountSessionCard, CountSteps } from "./count-session-view";
import { CountSlicePlanner } from "./count-slice-planner";
import { CountEndSummary, CountPlaceGroup, CountWalkControls } from "./count-walk-summary";
import { CountZeroFold } from "./count-zero-fold";
import { useCountWorkspace } from "./use-count-workspace";

/** The count screen. `panels` renders the sections that sit beside a count, such as sales records; the scope it gets keeps its identity across renders. */
export function CountWorkspace({ data, refresh, readState, panels }: { data: StockWorkspace; refresh: () => void; readState: AvailabilityReadState; panels: (scope: CustodyScope) => ReactNode }) {
  const count = useCountWorkspace(data, refresh, readState);
  const { scope, form, formReady, retired, storageBlocked, unsupportedForm, recorded, checking, locked, reviewLocked, ability, canAct, operation, countAttempt,
    attemptMismatch, archiveBlocked, conflictingForm, refusedCount, olderCount, notice, setNotice, step, status, lines, progress, visibleLines, visibleKeys, walkGroups, walkPlaces,
    tails, recentEntries, query, setQuery, place, setPlace, view, setView, currentFormRetained, review, update } = count;
  const lineSection = (line: CountGroupLine) => <CountLineCard key={line.key} line={line} tail={tails.get(line.key)!}
    sameName={lines.some(other => other.key !== line.key && other.wine === line.wine && other.location === line.location)} stockAt={data.observation?.completedAt} inputDisabled={locked || recorded}
    reviewDisabled={reviewLocked || recorded || !line.valid || !formReady} onFocus={() => count.focusLine(line.key)} onReview={checked => review([line], checked)} onValue={value => update(line, value)} />;
  function placeSections(location: string, placeLines: CountGroupLine[]) {
    const zero = placeLines.filter(line => line.nothingExpected);
    return <>{placeLines.filter(line => !line.nothingExpected).map(lineSection)}
      {zero.length ? <CountZeroFold location={location} lines={zero} filter={query.trim() || view !== "all" ? `${view} ${query.trim()}` : ""}>{zero.map(lineSection)}</CountZeroFold> : null}</>;
  }
  const serviceHref = `/pilot/service${scopeQuery({ businessId: scope.tenantId, venueId: scope.venueId })}`;
  const canOpenService = ability.state === "denied" ? Boolean(ability.capabilities?.service) : ability.state !== "allowed" || ability.capabilities?.service !== false;
  return <div className="space-y-lg"><header><h2 className="break-words text-control text-grey">At <span className="font-medium text-ink">{data.context.venueName}</span> · {data.context.businessName}</h2>{canOpenService ? <Link href={serviceHref} className="inline-flex min-h-11 items-center text-control underline focus-ring" onClick={(event) => { if (!requestWorkspaceNavigation(serviceHref)) event.preventDefault(); if (form && !currentFormRetained()) { event.preventDefault(); setNotice({ message: "Keep this tab open: some numbers aren’t saved on this device yet.", tone: "risk" }); } }}>Back to Service</Link> : null}</header>
    {ability.state === "denied" && !form ? null : <CountSteps step={step} />}
    <AccessNote ability={ability} task="count" selection={{ businessId: scope.tenantId, venueId: scope.venueId }} />
    <OperationRecovery saidBelow={form ? COUNT_HEADING_ID : undefined} journal={operation.journal} busy={operation.busy} blocked={!canAct||operation.blocked||archiveBlocked||attemptMismatch||!!form&&!retired&&!!countAttempt&&operation.pending&&!progress.complete} retryBlocked={checking} notice={notice.sent ? notice.message : operation.notice} retry={() => void count.retryOperation()} abandon={count.abandonOperation} />
    {archiveBlocked&&<ArchiveBlockedPanel onRetry={count.retryReadingArchive} />}
    {attemptMismatch&&countAttempt&&<FrozenAttemptPanel attempt={countAttempt} disabled={!canAct||operation.busy||operation.blocked||storageBlocked||retired||archiveBlocked} onRecover={count.recoverFrozenAttempt} />}
    {conflictingForm&&<ConflictingObservations form={conflictingForm} />}
    {!form&&countAttempt&&(operation.journal?.status==="uncertain"||operation.journal?.status==="prepared")&&<SentCountPanel attempt={countAttempt} />}
    {count.planBehind&&<PlanBehindPanel onRetry={count.settleAgain} />}
    {refusedCount&&<RefusedNumbers refused={refusedCount} />}
    {!form ? (canAct ? <CountSlicePlanner data={data} settled={count.settled} stockCurrent={readState === "current"} disabled={locked} begin={(selector, key, raw) => void count.begin(selector, key, raw)} /> : null) : <section aria-label="This count"><CountSessionCard form={form} retired={retired} waiting={countAttempt?.command.sessionId === form.session.sessionId && (operation.journal?.status === "prepared" || operation.journal?.status === "uncertain")} unsupported={unsupportedForm} recorded={recorded} />
    <CountProgressPanel lines={lines} progress={progress} shown={visibleLines.length} query={query} place={place} view={view} onQuery={setQuery} onPlace={setPlace} onView={setView}>
      <CountWalkControls key={form.session.sessionId} lines={lines} visibleKeys={visibleKeys} query={query} place={place} view={view} disabled={locked || recorded} onView={setView} onClearFilters={() => { setQuery(""); setPlace(""); setView("all"); }} />
    </CountProgressPanel><CountRecentStrip key={form.session.sessionId} entries={recentEntries} visibleKeys={visibleKeys} disabled={locked || recorded} />
    <form className="mt-md space-y-md" onSubmit={event => event.preventDefault()}>{walkGroups.map(group => <CountPlaceGroup key={group.location} location={group.location} progress={walkPlaces.get(group.location)}>{placeSections(group.location, group.lines)}</CountPlaceGroup>)}<CountEndSummary lines={lines} tails={tails} status={status} /></form>
      {canAct && !retired && !recorded ? <section aria-label="Finish the count" className="mt-md rounded-card border border-rule bg-surface shadow-card p-md"><h3 className="font-serif text-subheading">Record the count</h3><p className="mt-xs text-control">Recording sets stock to what you counted, for every line in this count. If the bottles in this count changed after it started, nothing is recorded and you&rsquo;ll be told.</p>{!progress.complete ? <p className="mt-xs text-control text-ink-soft">Tick every line first: {plural(progress.remaining, "line")} still to check{progress.invalid ? `, ${plural(progress.invalid, "line")} need a number` : ""}.</p> : null}<PressButton type="button" className="mt-md" tone="primary" busy={operation.busy || checking} disabled={locked || recorded || !progress.complete || !formReady} onClick={() => void count.submit()}>Record count</PressButton></section> : null}
    {canAct ? <PressButton className="mt-md" disabled={operation.pending || operation.busy || checking || archiveBlocked} onClick={count.newSession}>{retired ? "Clear this closed count" : recorded ? "Start another count" : "Discard this count and start over"}</PressButton> : null}</section>}
    {panels(scope)}
    <p role="status" className={`text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ink-soft"}`}>{notice.sent ? "" : notice.message}</p>{storageBlocked && form && !retired ? <PressButton onClick={count.retryRetaining}>Try saving again</PressButton> : null}{olderCount && storageBlocked && !form && canAct ? <PressButton disabled={operation.pending || operation.busy || operation.blocked} onClick={count.setAsideOlder}>Set the older count aside</PressButton> : null}{storageBlocked && (!form || retired) ? <PressButton onClick={count.retryReading}>Try reading the saved count again</PressButton> : null}</div>;
}
