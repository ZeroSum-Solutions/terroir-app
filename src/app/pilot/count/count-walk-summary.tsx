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
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    const track = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const key = target.dataset.countKey ?? target.dataset.countReviewKey;
      if (key) setLastKey(key);
    };
    document.addEventListener("focusin", track);
    return () => document.removeEventListener("focusin", track);
  }, []);
  useEffect(() => {
    const key = pendingFocus.current;
    if (key && visibleKeys.has(key) && focusCountInput(key)) pendingFocus.current = null;
  });
  const hiddenLine = hidden === null ? null : ordered.find(line => line.key === hidden && !line.reviewed && !visibleKeys.has(line.key)) ?? null;
  function jump() {
    const next = findNextUnreviewed(ordered, lastKey);
    if (!next) return;
    if (visibleKeys.has(next.key) && focusCountInput(next.key)) { setHidden(null); return; }
    setHidden(next.key);
  }
  function revealHidden() {
    if (!hiddenLine) return;
    pendingFocus.current = hiddenLine.key;
    setHidden(null);
    onClearFilters();
  }
  return <div className="grid gap-xs">
    <div role="group" aria-label="Count walk shortcuts" className="flex flex-wrap gap-xs">
      <PressButton type="button" className="min-h-11 px-sm" aria-pressed={view === "remaining"}
        onClick={() => onView(view === "remaining" ? "all" : "remaining")}>Uncounted only ({remaining})</PressButton>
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

/**
 * Read-only end-of-count summary over the whole cutoff. It never marks reviews,
 * never changes the record button and never says stock has changed.
 */
export function CountEndSummary({ lines }: { lines: readonly CountLine[] }) {
  const summary = summarizeCountWalk(lines);
  const headingId = useId();
  return <div role="region" aria-labelledby={headingId} className="space-y-sm rounded-card border border-edge bg-surface p-md">
    <h4 id={headingId} className="font-serif text-subheading">Whole cutoff summary</h4>
    <p className="text-control text-ink-soft">Covers every observation in this saved cutoff, including lines hidden by filters. Stock has not changed.</p>
    <dl className="grid grid-cols-2 gap-sm">
      <Stat label="Reviewed" value={summary.reviewed} />
      <Stat label="Uncounted" value={summary.remaining} />
      <Stat label="Discrepancies" value={summary.discrepancies} />
      <Stat label="Invalid" value={summary.invalid} risk={summary.invalid > 0} />
    </dl>
    <p className="text-control">{summary.ready
      ? `All ${summary.total} observations are reviewed and valid. Check the discrepancies below, then record when ready.`
      : `${summary.reviewed} of ${summary.total} reviewed. Every observation must be valid and reviewed before the whole count can be recorded.`}</p>
    {summary.placeBreakdown.length > 0 ? <details className="text-control">
      <summary className="flex min-h-11 items-center focus-ring">Progress by place</summary>
      <ul className="space-y-xs">{summary.placeBreakdown.map(row => <li key={row.location} className="break-words">
        {row.location}: {row.reviewed} of {row.total} reviewed · {row.discrepancies} {row.discrepancies === 1 ? "discrepancy" : "discrepancies"} · {row.invalid} invalid
      </li>)}</ul>
    </details> : null}
    {summary.discrepancies > 0 ? <details className="text-control" open>
      <summary className="flex min-h-11 items-center focus-ring">Check {summary.discrepancies} {summary.discrepancies === 1 ? "discrepancy" : "discrepancies"} before recording</summary>
      <ul aria-label="Count discrepancies" className="space-y-xs">{summary.discrepancyLines.map(line => <li key={line.key} className="break-words">
        {line.wine} · {line.location}: expected {line.expected} {countWalkUnit(line.kind, line.expected)} → observed {line.observed} {countWalkUnit(line.kind, line.observed)} ({signedCountDifference(line.kind, line.difference)})
      </li>)}</ul>
    </details> : null}
    {summary.invalid > 0 ? <div className="text-control text-risk-ink">
      <p>{summary.invalid} invalid {summary.invalid === 1 ? "observation needs" : "observations need"} a valid whole number:</p>
      <ul aria-label="Invalid count observations" className="space-y-xs">{summary.invalidLines.map(line => <li key={line.key} className="break-words">
        {line.wine} · {line.location}: {line.value === "" ? "no value entered" : `“${line.value}” is not a valid ${line.kind === "bottle" ? "ml" : "package"} count`}
      </li>)}</ul>
    </div> : null}
  </div>;
}
