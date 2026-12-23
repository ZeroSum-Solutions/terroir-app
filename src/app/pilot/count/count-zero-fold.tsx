import { useState, type ReactNode } from "react";
import type { CountGroupLine } from "./count-groups";
import { lineDiffers } from "./count-progress";

/**
 * Sealed wines Terroir expects none of. They stay in the count at 0, folded away until a bottle turns up. Each wine
 * keeps its own tick next to its name, so nobody records a 0 for a wine they were never shown. The fold opens by itself
 * at each new search or filter, and when another line in it needs attention; only the person closes it again.
 */
export function CountZeroFold({ location, lines, filter, children }: {
  location: string; lines: readonly CountGroupLine[]; filter: string; children: ReactNode;
}) {
  const unchecked = lines.filter(line => !line.reviewed).length, found = lines.filter(lineDiffers).length, invalid = lines.filter(line => !line.valid).length;
  const changed = lines.filter(line => line.outsideWas !== null).length;
  // Each reason is followed on its own: a bottle found earlier must not keep a later search from opening the fold.
  const [seen, setSeen] = useState({ filter, found, invalid, changed });
  const [open, setOpen] = useState(filter !== "" || found > 0 || invalid > 0 || changed > 0);
  if (seen.filter !== filter || seen.found !== found || seen.invalid !== invalid || seen.changed !== changed) {
    setSeen({ filter, found, invalid, changed });
    if (filter !== "" && filter !== seen.filter || found > seen.found || invalid > seen.invalid || changed > seen.changed) setOpen(true);
  }
  const notes = [unchecked ? `${unchecked} still to check` : "All checked", ...(found ? [`bottles found on ${found}`] : []), ...(invalid ? [`${invalid} ${invalid === 1 ? "needs" : "need"} a number`] : [])];
  return <div className="rounded-card border border-rule p-md">
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer items-center text-control focus-ring">Nothing expected here ({lines.length})</summary>
      <p className="mb-md text-control text-ink-soft">Terroir expects none of these at {location}. Tick each wine you found none of. If you find a bottle, change its number first. A bottle from a delivery that was taken back can’t be counted; receive it as a new delivery.</p>
      <div className="space-y-md">{children}</div>
    </details>
    <p className="text-control text-ink-soft">{notes.join(" · ")}</p>
  </div>;
}
