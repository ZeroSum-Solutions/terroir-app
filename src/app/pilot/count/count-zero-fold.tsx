import { useState, type ReactNode } from "react";
import type { CountGroupLine } from "./count-groups";
import { lineDiffers } from "./count-progress";

/**
 * Sealed wines Terroir expects none of. They stay in the count at 0, folded away until a bottle turns up. Each wine
 * keeps its own tick next to its name, so nobody records a 0 for a wine they were never shown. The fold opens by itself
 * while a search or filter is on, or when a line in it needs attention; only the person closes it again.
 */
export function CountZeroFold({ location, lines, filtered, children }: {
  location: string; lines: readonly CountGroupLine[]; filtered: boolean; children: ReactNode;
}) {
  const unchecked = lines.filter(line => !line.reviewed).length, found = lines.filter(lineDiffers).length, invalid = lines.filter(line => !line.valid).length;
  const show = filtered || found > 0 || invalid > 0;
  const [open, setOpen] = useState(show), [shown, setShown] = useState(show);
  if (shown !== show) { setShown(show); if (show) setOpen(true); }
  const notes = [unchecked ? `${unchecked} still to check` : "All checked", ...(found ? [`bottles found on ${found}`] : []), ...(invalid ? [`${invalid} ${invalid === 1 ? "needs" : "need"} a number`] : [])];
  return <div className="rounded-card border border-rule p-md">
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer items-center text-control focus-ring">Nothing expected here ({lines.length})</summary>
      <p className="mb-md text-control text-ink-soft">Terroir expects none of these at {location}. Tick each wine you found none of. If you find a bottle, change its number first.</p>
      <div className="space-y-md">{children}</div>
    </details>
    <p className="text-control text-ink-soft">{notes.join(" · ")}</p>
  </div>;
}
