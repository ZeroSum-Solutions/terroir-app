"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountLine, CountView } from "./count-progress";
import { parseWholeCount } from "./count-fast-entry";
import { focusCountInput } from "./focus-count-input";
import { findNextUnreviewed, orderCountWalk, summarizeCountWalk, type CountWalkPlace } from "./count-walk";
import { differenceWords, plural } from "../service/service-words";

const amount = (kind: CountLine["kind"], value: number) => kind === "bottle" ? `${value} ml` : plural(value, "sealed bottle");

function invalidWords({ kind, value, max }: CountLine): string {
  if (value === "") return "no value entered";
  if ((parseWholeCount(value) ?? 0) > max) return kind === "bottle" ? `${value} ml is more than this ${max} ml bottle holds` : `${value} is more than the ${max} bottles one line can hold`;
  return `“${value}” isn’t a whole number${kind === "bottle" ? " of ml" : " of bottles"}`;
}

export const VIEW_NAMES: Record<CountView, string> = { all: "Everything", remaining: "Not checked yet", discrepancies: "Different from expected" };

/** Plain-language list of the filters that currently hide a line. */
function activeFilters(query: string, place: string, view: CountView): string {
  const parts = [query.trim() ? `search “${query.trim()}”` : "", place ? `place ${place}` : "", view !== "all" ? `“${VIEW_NAMES[view]}”` : ""];
  return parts.filter(Boolean).join(", ") || "the current view";
}

/**
 * Quick walk controls. "Not checked yet" only switches the view filter; "Next to check" only moves focus.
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
    <div role="group" aria-label="Counting shortcuts" className="flex flex-wrap gap-xs">
      <PressButton type="button" className="min-h-11 px-sm" aria-pressed={view === "remaining"}
        onClick={() => { pendingFocus.current = null; setHidden(null); onView(view === "remaining" ? "all" : "remaining"); }}>Not checked yet ({remaining})</PressButton>
      <PressButton type="button" className="min-h-11 px-sm" disabled={disabled || remaining === 0} onClick={jump}>Next to check</PressButton>
    </div>
    {remaining === 0 && ordered.length > 0 ? <p className="text-control text-ink-soft">Every line is checked. Changing a number clears its tick.</p> : null}
    {hiddenLine ? <div role="status" className="grid gap-xs rounded-card border border-rule p-sm text-control">
      <p>The next line to check, {hiddenLine.wine} at {hiddenLine.location}, is hidden by {activeFilters(query, place, view)}.</p>
      <PressButton type="button" className="min-h-11 justify-self-start px-sm" disabled={disabled} onClick={revealHidden}>Show everything and go to it</PressButton>
    </div> : null}
  </div>;
}

/** One place's header during the walk. Progress counts the whole place in this cutoff, not only the lines shown. */
export function CountPlaceGroup({ location, progress, children }: { location: string; progress?: CountWalkPlace; children: ReactNode }) {
  const headingId = useId();
  return <div role="group" aria-labelledby={headingId} className="space-y-md">
    <div className="border-b border-rule pb-xs">
      <h4 id={headingId} className="break-words font-serif text-subheading">{location}</h4>
      {progress ? <p className="text-control text-ink-soft">{progress.reviewed} of {progress.total} checked in {location}{progress.discrepancies ? ` · ${progress.discrepancies} different from expected` : ""}{progress.invalid ? ` · ${progress.invalid} need a number` : ""}</p> : null}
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
  return tail ? `${base} · ref ${tail}` : base;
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
export function CountEndSummary({ lines, tails, status = "editing", refused = "stock changed first" }: {
  lines: readonly CountLine[]; tails?: ReadonlyMap<string, string>; status?: CountEndStatus;
  /** Why a rejected count was refused, when it was not that stock changed. */
  refused?: string;
}) {
  const summary = summarizeCountWalk(lines);
  const headingId = useId();
  const varianceCounts = labelCounts(summary.discrepancyLines);
  const invalidCounts = labelCounts(summary.invalidLines);
  const statusLine = status === "recorded"
    ? "Count recorded."
    : status === "rejected"
      ? `The count wasn’t recorded because ${refused}. See the message at the top.`
      : status === "pending"
        ? "Sending, or waiting to hear back. See the message at the top before trying again."
        : status === "blocked"
          ? "Recording is paused. See the message at the top."
          : status === "retired"
            ? "This count is finished. Its numbers can’t be changed."
            : summary.ready
              ? `All ${summary.total} lines are checked. Look over any differences below, then record the count.`
              : `${summary.reviewed} of ${summary.total} checked. Check every line before recording the count.`;
  return <div role="region" aria-labelledby={headingId} className="space-y-sm rounded-card border border-rule bg-surface shadow-card p-md">
    <h4 id={headingId} className="font-serif text-subheading">Count summary</h4>
    <p className="text-control text-ink-soft">Covers every line in this count, including hidden ones.{status === "editing" ? " Nothing changes stock until you record." : ""}</p>
    <dl className="grid grid-cols-2 gap-sm">
      <Stat label="Checked" value={summary.reviewed} />
      <Stat label="Not checked" value={summary.remaining} />
      <Stat label="Different" value={summary.discrepancies} />
      <Stat label="Need a number" value={summary.invalid} risk={summary.invalid > 0} />
    </dl>
    <p className="text-control">{statusLine}</p>
    {summary.placeBreakdown.length > 0 ? <details className="text-control">
      <summary className="flex min-h-11 items-center focus-ring">Progress by place</summary>
      <ul className="space-y-xs">{summary.placeBreakdown.map(row => <li key={row.location} className="break-words">
        {row.location}: {row.reviewed} of {row.total} checked · {row.discrepancies} different · {row.invalid} need a number
      </li>)}</ul>
    </details> : null}
    {summary.discrepancies > 0 ? <details className="text-control" open>
      <summary className="flex min-h-11 items-center focus-ring">{status === "editing"
        ? `Look over ${plural(summary.discrepancies, "difference")} before recording`
        : `${plural(summary.discrepancies, "difference")} in this count`}</summary>
      <ul aria-label="Differences from expected" className="space-y-xs">{summary.discrepancyLines.map(line => <li key={line.key} className="break-words">
        {summaryRowLabel(line, varianceCounts, tails)}: expected {amount(line.kind, line.expected)}, counted {amount(line.kind, line.observed)} ({line.uneven && line.difference === 0 ? "same total" : differenceWords(line.observed, line.expected, line.kind === "bottle" ? "ml" : "bottle").toLowerCase()}{line.uneven ? "; the numbers saved for its deliveries differ, see the line" : ""})
      </li>)}</ul>
    </details> : null}
    {summary.invalid > 0 ? <div className="text-control text-risk-ink">
      <p>{summary.invalid === 1 ? "1 line needs" : `${summary.invalid} lines need`} a different number:</p>
      <ul aria-label="Lines that need a number" className="space-y-xs">{summary.invalidLines.map(line => <li key={line.key} className="break-words">
        {summaryRowLabel(line, invalidCounts, tails)}: {invalidWords(line)}
      </li>)}</ul>
    </div> : null}
  </div>;
}
