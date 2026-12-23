"use client";
import { useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import {
  causeWords, gapWords, isPossibleSwap, mlWords, NO_SALES_ACCESS, POSSIBLE_SWAP, SALES_UNCHECKED, TWO_COUNTS_NEEDED, venueTime, wineCount,
} from "@/domains/pilot/reconciliation/plain-words";
import { groupWines, type ComparedWine, type UncomparedWine, type VarianceGroups, type VarianceReviewView, type VarianceWine } from "./variance-review-view";
import { recordWords, reviewNote, uncomparedReason, windowWords, wineLabel, wineNote } from "./variance-review-words";

export const VARIANCE_CARD = "rounded-card border border-rule bg-surface p-md shadow-card";
export const VARIANCE_HEADING = "How your last counts compare";
const SUMMARY = "min-h-11 cursor-pointer py-sm text-control focus-ring";
/** Wines shown in a group before the rest are asked for. */
const GROUP_LIMIT = 8;

function Figure({ name, children }: { name: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-body-sm text-ink-soft">{name}</dt><dd className="mt-2xs break-words text-control font-medium tabular-nums text-ink">{children}</dd></div>;
}

function Causes({ wine }: { wine: ComparedWine }) {
  const part = wine.candidates.filter(item => item.attributedMl !== 0);
  const given = new Set(part.map(item => causeWords(item.kind)));
  // A second record of a kind that already has an amount is "another" one, so the two lines never contradict.
  const rest = [...new Set(wine.candidates.filter(item => item.attributedMl === 0 && !isPossibleSwap(item)).map(item => causeWords(item.kind)))]
    .map(words => given.has(words) ? words.replace(/^an? /, "another ") : words);
  return <div className="mt-sm text-control">
    {part.length === 0 ? <p>Nothing on record explains it.</p> : null}
    <ul aria-label={`What may explain the gap for ${wineLabel(wine.label)}`} className="divide-y divide-rule">
      {part.map((item, index) => <li key={index} data-variance-cause className="flex items-baseline justify-between gap-md py-xs">
        <span className="min-w-0 break-words">May be {causeWords(item.kind)}</span><span className="shrink-0 tabular-nums">{mlWords(Math.abs(item.attributedMl))}</span></li>)}
      <li data-variance-unexplained className="flex items-baseline justify-between gap-md py-xs font-medium">
        <span>Not explained yet</span><span className="shrink-0 tabular-nums">{mlWords(Math.abs(wine.unexplained))}</span></li>
    </ul>
    {rest.length > 0 ? <p className="mt-xs text-body-sm text-ink-soft">Also on record, but none of the gap is put down to it: {rest.join(", ")}.</p> : null}
    {wine.candidates.some(isPossibleSwap) ? <p className="mt-xs text-body-sm text-ink-soft">{POSSIBLE_SWAP}</p> : null}
  </div>;
}

function Records({ wine, timeZone }: { wine: VarianceWine; timeZone?: string }) {
  if (wine.citations.length === 0) return null;
  return <details className="mt-xs"><summary className={SUMMARY}>Records used ({wine.citations.length})<span className="sr-only"> for {wineLabel(wine.label)}</span></summary>
    {wine.status === "available" && wine.linkedCount > 0 ? <p className="text-body-sm text-ink-soft">{wine.linkedCount === 1 ? "1 sale is" : `${wine.linkedCount} sales are`} matched to a pour, so each is counted once.</p> : null}
    <ul className="space-y-2xs text-body-sm text-ink-soft">{wine.citations.map(record => <li key={record.id}>{recordWords(record, timeZone)}</li>)}</ul>
  </details>;
}

function WineRow({ wine, timeZone }: { wine: VarianceWine; timeZone?: string }) {
  const compared = wine.status === "available";
  const when = windowWords(wine.window, timeZone), note = wineNote(wine);
  return <li data-package-id={wine.packageId} data-variance-wine={compared ? "compared" : "uncompared"} className="py-md first:pt-sm last:pb-0">
    <h5 className="break-words text-control font-medium text-ink">{wineLabel(wine.label)}</h5>
    {when ? <p data-package-window className="mt-2xs text-body-sm text-ink-soft">{when}</p> : null}
    <dl className="mt-sm grid grid-cols-2 gap-sm sm:grid-cols-3">
      <Figure name="Expected">{compared ? mlWords(wine.expected) : "Not known"}</Figure>
      <Figure name="Counted">{wine.counted === null ? "Not counted" : mlWords(wine.counted)}</Figure>
      <Figure name="Gap">{!compared ? "Not known" : wine.variance === 0 ? "None" : gapWords(wine.variance)}</Figure>
    </dl>
    {!compared ? <p data-variance-reason className="mt-sm text-control">{uncomparedReason(wine)}</p> : wine.variance !== 0 ? <Causes wine={wine} /> : null}
    {note ? <p role="note" className="mt-sm text-control text-ink-soft">{note}</p> : null}
    <Records wine={wine} timeZone={timeZone} />
  </li>;
}

function WineList({ wines, timeZone }: { wines: readonly VarianceWine[]; timeZone?: string }) {
  const [all, setAll] = useState(false);
  const left = wines.length - GROUP_LIMIT;
  return <><ul className="divide-y divide-rule">{(all ? wines : wines.slice(0, GROUP_LIMIT)).map(wine => <WineRow key={wine.packageId} wine={wine} timeZone={timeZone} />)}</ul>
    {left > 0 ? <PressButton className="mt-sm" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? "Show fewer" : `Show ${left} more`}</PressButton> : null}</>;
}

const awaitsSecondCount = (wine: UncomparedWine) => wine.window?.openingBasis === "none" && wine.reason !== "ambiguous_revision";

/** "2 wines short, 1 over, 3 couldn’t be compared, 12 match." */
function headline({ short, over, uncompared, matching }: VarianceGroups): string {
  const compared = short.length + over.length + matching.length;
  // "Yet" is only true while the wines wait for a second count.
  if (compared === 0 && uncompared.every(awaitsSecondCount)) return "There’s nothing to compare yet.";
  if (compared === 0) return uncompared.length === 1 ? "1 wine couldn’t be compared." : `None of the ${wineCount(uncompared.length)} could be compared.`;
  if (short.length + over.length === 0) {
    return uncompared.length === 0 ? `Everything matches: ${wineCount(compared)}.`
      : `Everything that could be compared matches: ${wineCount(compared)}. ${uncompared.length} couldn’t be compared.`;
  }
  const parts = [
    ...(short.length ? [`${wineCount(short.length)} short`] : []),
    ...(over.length ? [`${short.length ? over.length : wineCount(over.length)} over`] : []),
    ...(uncompared.length ? [`${uncompared.length} couldn’t be compared`] : []),
    ...(matching.length ? [`${matching.length} ${matching.length === 1 ? "matches" : "match"}`] : []),
  ];
  return `${parts.join(", ")}.`;
}

export type VarianceReviewPanelProps = {
  view: VarianceReviewView;
  /** The venue's zone. Left out, times are on the reader's own clock. */
  timeZone?: string;
  /** Said while a newer comparison is on its way. */
  status?: string;
  action?: ReactNode;
};

/** What each wine should have held at the last count, what was counted, and what may explain the gap. It only reads. */
export function VarianceReviewPanel({ view, timeZone, status, action }: VarianceReviewPanelProps) {
  const groups = groupWines(view.packages);
  const compared = groups.short.length + groups.over.length + groups.matching.length;
  const noSales = view.posIncluded === false && compared === 0;
  const from = venueTime(view.openingAt, timeZone), to = venueTime(view.cutoff, timeZone);
  const showsWindow = !noSales && compared > 0 && from !== null && to !== null;
  // Every time on the panel is on the reader's clock unless the venue's zone is known.
  const showsOtherTimes = !noSales && view.packages.some(wine => windowWords(wine.window) || wine.citations.some(record => record.occurredAt && venueTime(record.occurredAt)));
  const note = noSales ? null : reviewNote(view);
  const sections = [["Short", groups.short], ["Over", groups.over], ["Couldn’t be compared", groups.uncompared]] as const;
  return <section aria-label={VARIANCE_HEADING} aria-busy={status ? true : undefined} className={VARIANCE_CARD}>
    <h3 className="font-serif text-subheading">{VARIANCE_HEADING}</h3>
    <p className="mt-xs text-control text-ink-soft">What each wine should have held at its last count, and what was counted. Looking at this changes nothing.</p>
    {view.isSyntheticDemo ? <p role="note" className="mt-xs text-control text-ink-soft">This is an invented example, not your stock.</p> : null}
    {status ? <p role="status" className="mt-xs text-control text-ink-soft">{status}</p> : null}
    <p data-variance-summary className="mt-sm text-control font-medium">{noSales ? NO_SALES_ACCESS : headline(groups)}</p>
    {showsWindow ? <p data-variance-window className="mt-2xs text-body-sm text-ink-soft">From {from} to {to}{timeZone ? "" : ", on this device’s clock"}. Each wine is compared between its own two counts.</p>
      : showsOtherTimes && !timeZone ? <p data-variance-clock className="mt-2xs text-body-sm text-ink-soft">Times are on this device’s clock.</p> : null}
    {!noSales && view.packages.length === 0 && !note ? <p className="mt-2xs text-control">{TWO_COUNTS_NEEDED}</p> : null}
    {note ? <p role="note" className="mt-xs text-control">{note}</p> : null}
    {!noSales && view.packages.length > 0 && view.unmappedPos?.status === "unavailable" ? <p className="mt-xs text-control text-ink-soft">{SALES_UNCHECKED}</p> : null}
    {noSales ? null : sections.map(([name, wines]) => wines.length > 0 ? <section key={name} aria-label={name} className="mt-lg border-t border-rule pt-md">
      <h4 className="text-control font-medium">{name} ({wines.length})</h4><WineList wines={wines} timeZone={timeZone} /></section> : null)}
    {groups.matching.length > 0 ? <details className="mt-lg border-t border-rule pt-xs"><summary className={SUMMARY}><h4 className="inline font-medium">Matching ({groups.matching.length})</h4></summary><WineList wines={groups.matching} timeZone={timeZone} /></details> : null}
    {action ? <div className="mt-lg">{action}</div> : null}
  </section>;
}
