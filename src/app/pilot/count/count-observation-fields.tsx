import { useId, type ReactNode } from "react";
import type { CountLine } from "./count-progress";
import { CountFastEntryControls } from "./count-fast-entry-controls";

export const INPUT = "mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";

/** One observation's input, quick-entry taps and review mark, named from visible wine, place and ID tail text instead of full UUIDs. */
export function CountObservationFields({ line, wine, place, tail, value, inputDisabled, reviewDisabled, onValue, onReview, children }: {
  line: Pick<CountLine, "kind" | "key" | "valid" | "reviewed" | "max">; wine: string; place: string; tail: string; value: string;
  inputDisabled: boolean; reviewDisabled: boolean; onValue: (value: string) => void; onReview: (checked: boolean) => void; children: ReactNode }) {
  const errorId = useId(); const bottle = line.kind === "bottle";
  const subject = `${wine} at ${place}, ID ${tail}`;
  const problem = bottle ? `Enter whole ml from 0 to ${line.max}.` : `Enter whole packages from 0 to ${line.max}.`;
  return <>
    <label className="mt-sm block text-control">{bottle ? "Observed ml" : "Observed sealed packages"}
      <input aria-label={`${bottle ? "Observed ml" : "Observed sealed packages"} for ${subject}`} data-count-key={line.key} className={INPUT} type="text"
        inputMode="numeric" maxLength={10} value={value} aria-invalid={!line.valid} aria-describedby={line.valid ? undefined : errorId}
        disabled={inputDisabled} onChange={event => onValue(event.target.value)} />
    </label>
    <CountFastEntryControls kind={line.kind} max={line.max} value={value} subject={subject} disabled={inputDisabled} onValue={onValue} />
    {!line.valid && <p id={errorId} className="mt-xs text-control text-risk-ink">{problem} Marking this review is unavailable until the value is valid.</p>}
    {children}
    <label className="mt-sm flex min-h-11 items-center gap-sm text-control">
      <input type="checkbox" aria-label={`${bottle ? "I checked this bottle and its observed ml" : "I checked this lot and its observed packages"}: ${subject}`}
        data-count-review-key={line.key} aria-describedby={line.valid ? undefined : errorId} checked={line.reviewed} disabled={reviewDisabled}
        onChange={event => onReview(event.target.checked)} />
      {bottle ? "I checked this bottle and its observed ml." : "I checked this lot and its observed packages."}
    </label>
  </>;
}

/** `name` is the displayed name text (kind, wine " at " place), so distinct wine/place splits that render alike still group together. */
/** Shortest ID tails (at least 8 hex chars) that keep every accessible name unique within the whole cutoff, independent of filters. */
export function countTails(rows: { key: string; name: string; parts: string[] }[]): Map<string, string> {
  const groups = new Map<string, typeof rows>(); for (const row of rows) groups.set(row.name, [...(groups.get(row.name) ?? []), row]);
  const tails = new Map<string, string>();
  for (const group of groups.values()) {
    const width = Math.max(...group.flatMap(row => row.parts.map(part => part.length)));
    let n = 8; const tail = (row: typeof rows[number]) => row.parts.map(part => `…${part.slice(-n)}`).join("/");
    while (n < width && new Set(group.map(tail)).size !== group.length) n++;
    for (const row of group) tails.set(row.key, tail(row));
  }
  return tails;
}
