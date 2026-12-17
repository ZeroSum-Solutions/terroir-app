import type { Shelf } from "@/lens/core/types";
import { wineById } from "@/lens/core/selectors";
import { wineStyleOf } from "@/lens/core/wine-style";

const list = (labels: string[]) => labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;

/**
 * Shelves and slots in a recessed well. Every slot that holds `wineId` shows the wine's colour behind an ink ring;
 * the lit slot also carries aria-current. The sentence under the rack names exactly the highlighted slots.
 */
export function RackMap({ shelves, litSlotId = null, placeLabel, wineId }:
  { shelves: Shelf[]; litSlotId?: string | null; placeLabel?: string; wineId?: string }) {
  const litWine = wineId ?? shelves.flatMap((shelf) => shelf.slots).find((slot) => slot.slotId === litSlotId)?.wineId ?? null;
  const mine = shelves.flatMap((shelf) => shelf.slots.filter((slot) => (litWine !== null && slot.wineId === litWine) || slot.slotId === litSlotId).map((slot) => slot.label));
  const wineStyle = wineStyleOf(litWine);
  const columns = Math.max(1, ...shelves.map((shelf) => shelf.slots.length));
  return (
    <div className="grid gap-xs">
      <div className="rack-well" aria-label={placeLabel ? `Rack map, ${placeLabel}` : "Rack map"} role="group">
        {shelves.map((shelf) => (
          <div key={shelf.shelfId} className="mb-xs grid items-center gap-xs last:mb-3xs" style={{ gridTemplateColumns: `20px repeat(${columns}, minmax(0, 1fr))` }}>
            <span className="text-caption font-semibold text-ink-soft" aria-hidden="true">{shelf.label}</span>
            <ol className="contents" aria-label={`Shelf ${shelf.label}`}>
              {shelf.slots.map((slot) => {
                const lit = slot.slotId === litSlotId;
                const mineSlot = lit || (litWine !== null && slot.wineId === litWine);
                const wine = slot.wineId ? wineById(slot.wineId) : undefined;
                return (
                  <li key={slot.slotId} aria-label={`${slot.label}: ${wine ? wine.wineName : "empty"}${mineSlot ? ", this wine" : ""}${lit ? ", this slot" : ""}`} aria-current={lit ? "location" : undefined}
                    data-slot={mineSlot ? "this" : slot.wineId ? "filled" : "empty"} data-style={mineSlot ? wineStyle ?? "none" : undefined} className="rack-slot" />
                );
              })}
            </ol>
          </div>
        ))}
      </div>
      <p className="rack-legend" aria-hidden="true">
        <span><span className="rack-slot" data-slot="this" data-style={wineStyle ?? "none"} />This wine</span>
        <span><span className="rack-slot" data-slot="filled" />Other wine</span>
        <span><span className="rack-slot" data-slot="empty" />Empty</span>
      </p>
      <p data-testid="rack-words" className="text-body-sm text-ink-soft">
        {mine.length === 0 ? "This wine has no slot on this shelf." : `This wine is in ${mine.length === 1 ? "1 slot" : `${mine.length} slots`} here: ${list(mine)}.`}
      </p>
    </div>
  );
}
