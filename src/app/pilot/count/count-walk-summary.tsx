"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountLine, CountView } from "./count-progress";
import { countWalkUnit, findNextUnreviewed, orderCountWalk, signedCountDifference, summarizeCountWalk, type CountWalkPlace } from "./count-walk";

const VIEW_NAMES: Record<CountView, string> = { all: "All observations", remaining: "Still to review", discrepancies: "Discrepancies" };

function focusCountInput(key: string): boolean {
  const target = [...document.querySelectorAll<HTMLInputElement>("input[data-count-key]")].find(input => input.dataset.countKey === key);
  if (!target || target.disabled) return false;
  target.focus();
  return document.activeElement === target;
}

/** Plain-language list of the filters that currently hide a line. */
function activeFilters(query: string, place: string, view: CountView): string {
  const parts = [query.trim() ? `search “${query.trim()}”` : "", place ? `place ${place}` : "", view !== "all" ? `view ${VIEW_NAMES[view]}` : ""];
  return parts.filter(Boolean).join(", ") || "the current view";
}

/**
 * Quick walk controls. "Uncounted only" only switches the view filter; "Next unreviewed" only moves focus.
 * Neither changes a value, a review mark or what the whole count records.
 */
export function CountWalkControls({ lines, visibleKeys, query, place, view, disabled, onView, onClearFilters }: {
  lines: readonly CountLine[]; visibleKeys: ReadonlySet<string>; query: string; place: string; view: CountView;
  disabled: boolean; onView: (view: CountView) => void; onClearFilters: () => void;
}) {
  const ordered = orderCountWalk(lines);
  const remaining = ordered.filter(line => !line.reviewed).length;
  const filterSig = `${query}\0${place}\0${view}`;
  const [prevFilterSig, setPrevFilterSig] = useState(filterSig);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const pendingFocus = useRef<{ key: string; filterSig: string } | null>(null);
  if (prevFilterSig !== filterSig) {
    setPrevFilterSig(filterSig);
    if (hidden !== null) setHidden(null);
  }
  useEffect(() => {
    const track = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const key = target.dataset.countKey ?? target.dataset.countReviewKey;
      if (key) {
        setLastKey(key);
        setHidden(null);
        if (pendingFocus.current && pendingFocus.current.key !== key) pendingFocus.current = null;
      }
    };
    document.addEventListener("focusin", track);
    return () => document.removeEventListener("focusin", track);
  }, []);
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    if (pending.filterSig !== filterSig && filterSig !== "\0\0all") { pendingFocus.current = null; return; }
    if (visibleKeys.has(pending.key) && focusCountInput(pending.key)) pendingFocus.current = null;
  });
  const hiddenLine = hidden !== null && prevFilterSig === filterSig
    ? ordered.find(line => line.key === hidden && !line.reviewed && !visibleKeys.has(line.key)) ?? null
    : null;
  function jump() {
    pendingFocus.current = null;
    const next = findNextUnreviewed(ordered, lastKey);
    if (!next) return;
    if (visibleKeys.has(next.key) && focusCountInput(next.key)) { setHidden(null); return; }
    setHidden(next.key);
  }
  function revealHidden() {
    if (!hiddenLine) return;
    pendingFocus.current = { key: hiddenLine.key, filterSig };
    setHidden(null);
    onClearFilters();
  }
  return <div className="grid gap-xs">
    <div role="group" aria-label="Count walk shortcuts" className="flex flex-wrap gap-xs">
      <PressButton type="button" className="min-h-11 px-sm" aria-pressed={view === "remaining"}
        onClick={() => { pendingFocus.current = null; setHidden(null); onView(view === "remaining" ? "all" : "remaining"); }}>Uncounted only ({remaining})</PressButton>
      <PressButton type="button" className="min-h-11 px-sm" disabled={disabled || remaining === 0} onClick={jump}>Next unreviewed</PressButton>
    </div>
    {remaining === 0 && ordered.length > 0 ? <p className="text-control text-ink-soft">Every observation is reviewed. Edit a value to review it again.</p> : null}
    {hiddenLine ? <div role="status" className="grid gap-xs rounded-card border border-edge p-sm text-control">
      <p>The next unreviewed line, {hiddenLine.wine} at {hiddenLine.location}, is filtered out by {activeFilters(query, place, view)}. Filters stay as they are unless you clear them.</p>
      <PressButton type="button" className="min-h-11 justify-self-start px-sm" disabled={disabled} onClick={revealHidden}>Clear filters and go to it</PressButton>
    </div> : null}
  </div>;
}

/** One place's header during the walk. Progress counts the whole place in this cutoff, not only the lines shown. */
export function CountPlaceGroup({ location, progress, children }: { location: string; progress?: CountWalkPlace; children: ReactNode }) {
  const headingId = useId();
  return <div role="group" aria-labelledby={headingId} className="space-y-md">
    <div className="border-b border-rule pb-xs">
      <h4 id={headingId} className="break-words font-serif text-subheading">{location}</h4>
      {progress ? <p className="text-control text-ink-soft">{progress.reviewed} of {progress.total} reviewed in {location}{progress.discrepancies ? ` · ${progress.discrepancies} ${progress.discrepancies === 1 ? "discrepancy" : "discrepancies"}` : ""}{progress.invalid ? ` · ${progress.invalid} invalid` : ""}</p> : null}
    </div>
    {children}
  </div>;
}

function Stat({ label, value, risk = false }: { label: string; value: number; risk?: boolean }) {
  return <div className="min-w-0"><dt className="text-control text-ink-soft">{label}</dt><dd className={`text-subheading ${risk ? "text-risk-ink" : ""}`}>{value}</dd></div>;
}

export type CountEndStatus = "editing" | "pending" | "rejected" | "blocked" | "recorded" | "retired";

function summaryRowLabel(
  row: { key: string; wine: string; location: string },
  counts: ReadonlyMap<string, number>,
  tails?: ReadonlyMap<string, string>,
): string {
  const base = `${row.wine} · ${row.location}`;
  const tail = (counts.get(`${row.wine}\0${row.location}`) ?? 0) > 1 ? tails?.get(row.key) : undefined;
  return tail ? `${base} · ID ${tail}` : base;
}

function labelCounts(rows: readonly { wine: string; location: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const k = `${row.wine}\0${row.location}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/**
 * Read-only end-of-count summary over the whole cutoff. Reflects the real operation
 * status so it never contradicts a pending or confirmed count.
 */
export function CountEndSummary({ lines, tails, status = "editing" }: {
  lines: readonly CountLine[]; tails?: ReadonlyMap<string, string>; status?: CountEndStatus;
}) {
  const summary = summarizeCountWalk(lines);
  const headingId = useId();
  const varianceCounts = labelCounts(summary.discrepancyLines);
  const invalidCounts = labelCounts(summary.invalidLines);
  const statusLine = status === "recorded"
    ? "Count recorded with a matching receipt."
    : status === "rejected"
      ? "The last recording attempt was rejected. Review the recovery notice above before continuing."
      : status === "pending"
        ? "Submission in progress or awaiting confirmation. Check the recovery status above before retrying."
        : status === "blocked"
          ? "Recording is currently blocked. Resolve the recovery notice above before continuing."
          : status === "retired"
            ? "Retired cutoff. These observations are read-only."
            : summary.ready
              ? `All ${summary.total} observations are reviewed and valid. Check any discrepancies below, then record when ready.`
              : `${summary.reviewed} of ${summary.total} reviewed. Every observation must be valid and reviewed before the whole count can be recorded.`;
  return <div role="region" aria-labelledby={headingId} className="space-y-sm rounded-card border border-edge bg-surface p-md">
    <h4 id={headingId} className="font-serif text-subheading">Whole cutoff summary</h4>
    <p className="text-control text-ink-soft">Covers every observation in this saved cutoff, including lines hidden by filters.{status === "editing" ? " Editing does not change stock." : ""}</p>
    <dl className="grid grid-cols-2 gap-sm">
      <Stat label="Reviewed" value={summary.reviewed} />
      <Stat label="Uncounted" value={summary.remaining} />
      <Stat label="Discrepancies" value={summary.discrepancies} />
      <Stat label="Invalid" value={summary.invalid} risk={summary.invalid > 0} />
    </dl>
    <p className="text-control">{statusLine}</p>
    {summary.placeBreakdown.length > 0 ? <details className="text-control">
      <summary className="flex min-h-11 items-center focus-ring">Progress by place</summary>
      <ul className="space-y-xs">{summary.placeBreakdown.map(row => <li key={row.location} className="break-words">
        {row.location}: {row.reviewed} of {row.total} reviewed · {row.discrepancies} {row.discrepancies === 1 ? "discrepancy" : "discrepancies"} · {row.invalid} invalid
      </li>)}</ul>
    </details> : null}
    {summary.discrepancies > 0 ? <details className="text-control" open>
      <summary className="flex min-h-11 items-center focus-ring">{status === "editing"
        ? `Check ${summary.discrepancies} ${summary.discrepancies === 1 ? "discrepancy" : "discrepancies"} before recording`
        : `${summary.discrepancies} ${summary.discrepancies === 1 ? "discrepancy" : "discrepancies"} in this cutoff`}</summary>
      <ul aria-label="Count discrepancies" className="space-y-xs">{summary.discrepancyLines.map(line => <li key={line.key} className="break-words">
        {summaryRowLabel(line, varianceCounts, tails)}: expected {line.expected} {countWalkUnit(line.kind, line.expected)} → observed {line.observed} {countWalkUnit(line.kind, line.observed)} ({signedCountDifference(line.kind, line.difference)})
      </li>)}</ul>
    </details> : null}
    {summary.invalid > 0 ? <div className="text-control text-risk-ink">
      <p>{summary.invalid} invalid {summary.invalid === 1 ? "observation needs" : "observations need"} a valid whole number:</p>
      <ul aria-label="Invalid count observations" className="space-y-xs">{summary.invalidLines.map(line => <li key={line.key} className="break-words">
        {summaryRowLabel(line, invalidCounts, tails)}: {line.value === "" ? "no value entered" : `“${line.value}” is not a valid ${line.kind === "bottle" ? "ml" : "package"} count`}
      </li>)}</ul>
    </div> : null}
  </div>;
}
