"use client";

import { useId, useRef, useState, type PointerEvent } from "react";
import { useTerroirReducedMotion } from "./use-reduced-motion";
import { Grid2X2, Rotate3D, Wine } from "lucide-react";
import { PressButton } from "./press-button";
import type { PreviewWine } from "./wine-card";
import "./cellar-explorer.css";

export type CellarShelf = { id: string; label: string; slots: { id: string; wineId: string | null }[] };
export const SAMPLE_SHELVES: CellarShelf[] = [
  { id: "a", label: "Shelf A", slots: [{ id: "a1", wineId: "sample-1" }, { id: "a2", wineId: "sample-1" }, { id: "a3", wineId: "sample-2" }, { id: "a4", wineId: null }] },
  { id: "b", label: "Shelf B", slots: [{ id: "b1", wineId: "sample-2" }, { id: "b2", wineId: null }, { id: "b3", wineId: "sample-3" }, { id: "b4", wineId: "sample-3" }] },
  { id: "c", label: "Shelf C", slots: [{ id: "c1", wineId: null }, { id: "c2", wineId: "sample-3" }, { id: "c3", wineId: null }, { id: "c4", wineId: "sample-1" }] },
];

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function CellarExplorer({ shelves, wines, onSelect }: { shelves: CellarShelf[]; wines: PreviewWine[]; onSelect: (wine: PreviewWine) => boolean }) {
  const [view, setView] = useState<"3d" | "2d">("3d");
  const [yaw, setYaw] = useState(-14);
  const [pitch, setPitch] = useState(12);
  const [slot, setSlot] = useState<string | null>(null);
  const reduced = useTerroirReducedMotion();
  const rotationId = useId();
  const pitchId = useId();
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const threeDimensional = view === "3d" && !reduced;

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!threeDimensional || event.button !== 0 || (event.target as Element).closest("button")) return;
    drag.current = { x: event.clientX, y: event.clientY, yaw, pitch };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    setYaw(clamp(drag.current.yaw + (event.clientX - drag.current.x) / 4, -32, 32));
    setPitch(clamp(drag.current.pitch - (event.clientY - drag.current.y) / 8, 0, 28));
  }

  const selected = shelves.flatMap((shelf) => shelf.slots).find((item) => item.id === slot);
  const selectedWine = wines.find((wine) => wine.id === selected?.wineId);

  return (
    <section aria-label="Sample cellar explorer" className="rounded-card border border-edge bg-surface p-md sm:p-lg">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div><h3 className="font-serif text-subheading text-ink">Your cellar, in place</h3><p className="mt-xs text-control text-ink-soft">Sample shelves and slots. No real cellar has been scanned.</p></div>
        <PressButton onClick={() => setView(threeDimensional ? "2d" : "3d")} disabled={!!reduced}>
          {threeDimensional ? <Grid2X2 size={20} strokeWidth={1.75} className="me-xs inline" aria-hidden="true" /> : <Rotate3D size={20} strokeWidth={1.75} className="me-xs inline" aria-hidden="true" />}
          {threeDimensional ? "Use 2D shelf view" : reduced ? "2D shelf view · reduced motion" : "Use 3D cellar view"}
        </PressButton>
      </div>
      <div className={`terroir-cellar-stage ${threeDimensional ? "is-3d" : "is-2d"}`} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}>
        <div className="terroir-cellar-rack" style={threeDimensional ? { transform: `rotateX(${pitch}deg) rotateY(${yaw}deg)` } : undefined}>
          {shelves.map((shelf) => (
            <div key={shelf.id} className="terroir-cellar-shelf">
              <p className="mb-xs text-control font-medium text-ink">{shelf.label}</p>
              <div className="terroir-cellar-slots">
                {shelf.slots.map((item, index) => {
                  const wine = wines.find((candidate) => candidate.id === item.wineId);
                  return (
                    <button key={item.id} type="button" className="terroir-cellar-slot focus-ring" aria-pressed={slot === item.id} aria-label={`${shelf.label}, slot ${index + 1}: ${wine ? `${wine.producer}, ${wine.name}` : "empty"}`} onClick={() => { if (wine && !onSelect(wine)) return; setSlot(item.id); }}>
                      <Wine size={20} strokeWidth={1.75} aria-hidden="true" className={wine ? "text-ink" : "text-ink-disabled"} />
                      <span className="text-control text-ink-soft">{index + 1}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      {threeDimensional ? (
        <div className="grid gap-sm border-t border-rule pt-md sm:grid-cols-2">
          <label htmlFor={rotationId} className="text-control text-ink-soft">Rotate left / right<input id={rotationId} type="range" min={-32} max={32} value={yaw} onChange={(event) => setYaw(Number(event.target.value))} className="mt-3xs block h-11 w-full accent-mark focus-ring" /></label>
          <label htmlFor={pitchId} className="text-control text-ink-soft">Tilt up / down<input id={pitchId} type="range" min={0} max={28} value={pitch} onChange={(event) => setPitch(Number(event.target.value))} className="mt-3xs block h-11 w-full accent-mark focus-ring" /></label>
        </div>
      ) : null}
      <p role="status" className="mt-sm text-control text-ink-soft">{slot ? `${slot.toUpperCase()} · ${selectedWine ? `${selectedWine.producer} ${selectedWine.name}` : "Empty sample slot"}` : "Choose a shelf slot to inspect its sample bottle."}</p>
    </section>
  );
}
