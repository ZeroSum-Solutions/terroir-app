import type { ReactNode } from "react";
import { plural } from "../service/service-words";
import type { CountGroupLine } from "./count-groups";

/** Sealed wines Terroir expects none of. They stay in the count at 0, folded away until a bottle turns up. */
export const nothingExpected = (line: CountGroupLine) => line.kind === "lot" && line.expected === 0;

/**
 * One tick covers the lines still at 0; a line where a bottle was found keeps its own tick. The fold opens by
 * itself while a search or filter is on, so a match is never out of sight.
 */
export function CountZeroFold({ location, lines, open, reviewDisabled, onReview, children }: {
  location: string; lines: readonly CountGroupLine[]; open: boolean; reviewDisabled: boolean;
  onReview: (lines: readonly CountGroupLine[], checked: boolean) => void; children: ReactNode;
}) {
  const none = lines.filter(line => line.valid && line.difference === 0);
  const found = lines.length - none.length;
  return <div className="rounded-card border border-rule p-md">
    <details key={open ? "open" : "folded"} open={open}>
      <summary className="flex min-h-11 cursor-pointer items-center text-control focus-ring">Nothing expected here ({lines.length})</summary>
      <p className="mb-md text-control text-ink-soft">Terroir expects none of these at {location}. They are recorded as 0. If you find a bottle, change its number.</p>
      <div className="space-y-md">{children}</div>
    </details>
    {none.length ? <label className="flex min-h-11 items-center gap-sm text-control">
      <input type="checkbox" data-count-zero-review checked={none.every(line => line.reviewed)} disabled={reviewDisabled}
        aria-label={`I found none of these ${plural(none.length, "wine")} at ${location}`} onChange={event => onReview(none, event.target.checked)} />
      I found none of {none.length === 1 ? "this wine" : `these ${none.length} wines`} here.
    </label> : null}
    {found ? <p className="text-control text-ink-soft">{plural(found, "line")} in this list {found === 1 ? "has" : "have"} a different number and {found === 1 ? "needs its" : "need their"} own tick.</p> : null}
  </div>;
}
