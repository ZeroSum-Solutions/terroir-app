"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { availableSlots, cellarLocation, DEMO_YEAR, WINE_LIST } from "@/lens/core/fixtures";
import { wineById, wineLabel } from "@/lens/core/selectors";
import { DEMO_RESET_EVENT, useDemoStore } from "@/lens/core/use-demo-store";
import { ProposalCard } from "@/lens/ui/proposal-card";
import { Button, WineThumb } from "@/lens/ui/kit";
import { ServeProposal, serveStatus, WindowBadge, WindowLine, WineName, type Serve } from "./cards";
import { windowStatus } from "./pick-rule";

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const field = "field-well min-h-11 min-w-0 rounded-pill border px-sm text-body-sm focus-ring";

export function CellarScreen({ initialQuery }: { initialQuery: string }) {
  const { state, markServed } = useDemoStore();
  const [query, setQuery] = useState(initialQuery);
  const [place, setPlace] = useState("");
  const [order, setOrder] = useState("window");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [serve, setServe] = useState<Serve | null>(null);
  useEffect(() => {
    const reset = () => {
      setQuery("");
      setPlace("");
      setOrder("window");
      setExpanded(null);
      setAdding(false);
      setServe(null);
    };
    window.addEventListener(DEMO_RESET_EVENT, reset);
    return () => window.removeEventListener(DEMO_RESET_EVENT, reset);
  }, []);
  const bottles = state.collector.bottles;
  const places = [...new Set(bottles.map((bottle) => bottle.place))].sort();
  const name = (id: string) => {
    const wine = wineById(id);
    return wine ? wineLabel(wine) : "Unknown wine";
  };
  const terms = fold(query).split(/\s+/);
  const rows = bottles.filter((bottle) => {
    const text = fold([name(bottle.wineId), cellarLocation(bottle), ...bottle.styles].join(" "));
    return (!place || place === bottle.place) && terms.every((term) => text.includes(term));
  }).sort((a, b) => {
    if (order === "place") return cellarLocation(a).localeCompare(cellarLocation(b));
    if (order === "name") return name(a.wineId).localeCompare(name(b.wineId));
    return a.window.to - b.window.to;
  });

  if (adding) return <AddBottle onClose={() => setAdding(false)} onAdded={() => {
    setAdding(false);
    setPlace("");
    setQuery("");
    setExpanded(null);
  }} />;

  if (serve) {
    const present = bottles.some((bottle) => bottle.bottleId === serve.bottleId);
    const status = serveStatus(serve, serve.bottleId, state.log, present);
    const confirm = () => {
      if (status !== "waiting") return;
      const result = markServed(serve.bottleId);
      if (!result.ok) {
        setServe({ ...serve, outcome: { kind: result.refusal } });
        return;
      }
      setServe({ ...serve, outcome: { kind: "done", operationId: result.operationId, at: result.state.log.at(-1)!.at } });
    };
    return (
      <section className="grid gap-md">
        <h1 tabIndex={-1} autoFocus className="font-display text-heading-sm">Cellar</h1>
        <ServeProposal id="cellar" serve={serve} status={status} confirm={confirm} onNotNow={() => setServe(null)} />
        <Button onClick={() => setServe(null)}>Back to cellar</Button>
      </section>
    );
  }

  return (
    <section className="grid min-w-0 gap-sm">
      <div className="flex items-center justify-between gap-xs">
        <h1 className="font-display text-heading-sm">Cellar</h1>
        <Button tone="primary" onClick={() => setAdding(true)}>Add bottle</Button>
      </div>
      <label className={`flex items-center gap-xs ${field}`}>
        <Search size={16} aria-hidden="true" />
        <input type="search" aria-label="Search cellar" placeholder="Wine, vintage or style" value={query}
          onChange={(event) => setQuery(event.target.value)} className="min-h-11 min-w-0 flex-1 bg-transparent text-control outline-none placeholder:text-ink-soft" />
      </label>
      <div className="grid grid-cols-2 gap-xs">
        <select aria-label="Storage place" className={field} value={place} onChange={(event) => setPlace(event.target.value)}>
          <option value="">All places</option>
          {place && !places.includes(place) && <option>{place}</option>}
          {places.map((label) => <option key={label}>{label}</option>)}
        </select>
        <select aria-label="Sort bottles" className={field} value={order} onChange={(event) => setOrder(event.target.value)}>
          <option value="window">Window end</option>
          <option value="name">Producer</option>
          <option value="place">Location</option>
        </select>
      </div>
      <p role="status" className="text-ledger text-ink-soft">{rows.length} of {bottles.length} bottles</p>
      {(query || place) && <Button className="justify-self-start" onClick={() => { setQuery(""); setPlace(""); }}>Clear filters</Button>}
      {rows.length === 0 ? <p>{bottles.length ? "No bottles match these filters." : "Your cellar is empty."}</p> : (
        <ul className="card-surface min-w-0 rounded-card px-sm">
          {rows.map((bottle) => {
            const open = expanded === bottle.bottleId;
            const wine = wineById(bottle.wineId);
            return (
              <li key={bottle.bottleId} className="border-b border-rule last:border-b-0">
                <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? null : bottle.bottleId)}
                  className="flex w-full items-center gap-xs rounded-md py-sm text-start focus-ring-inset">
                  <WineThumb label={wine?.wineName} wineId={bottle.wineId} />
                  <span className="grid min-w-0 flex-1 justify-items-start gap-2xs">
                    <WineName wineId={bottle.wineId} className="text-body-lg" />
                    <span className="text-body-sm text-mark">{cellarLocation(bottle)}</span>
                    <WindowBadge status={windowStatus(bottle.window, DEMO_YEAR)} />
                  </span>
                  <ChevronDown size={16} aria-hidden="true" className={open ? "rotate-180" : ""} />
                </button>
                {open && (
                  <div className="grid gap-xs pb-sm">
                    <p className="text-body-sm capitalize">{bottle.styles.join(" · ")}</p>
                    <p className="text-body-sm text-ink-soft"><WindowLine window={bottle.window} /></p>
                    <Button tone="primary" onClick={() => {
                      setServe({ bottleId: bottle.bottleId, wineId: bottle.wineId, place: cellarLocation(bottle), alternativeId: null });
                      window.scrollTo(0, 0);
                    }}>Mark as served</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function AddBottle({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { state, addToCellar } = useDemoStore();
  const slots = availableSlots(state.collector);
  const [wineId, setWineId] = useState(WINE_LIST[0].wineId);
  const [location, setLocation] = useState(slots[0]?.label ?? "");
  const [review, setReview] = useState(false);
  const [refused, setRefused] = useState(false);
  const count = state.collector.bottles.filter((row) => row.wineId === wineId).length;
  const stale = refused || !slots.some((slot) => slot.label === location);
  if (review) {
    return (
      <ProposalCard card={{ id: "cellar-add", kind: "receive.commit", source: { kind: "suggested", why: "You chose this wine and storage position." } }}
        caption="Cellar" title="Add one bottle" wineId={wineId} status={stale ? "out_of_date" : "waiting"}
        subtitle={<><WineName wineId={wineId} /> · {location}</>}
        rows={[{ label: "Bottles of this wine", before: count, after: stale ? count : count + 1, unit: "" }]}
        why={stale ? "Choose a free slot and try again." : "Confirm to put this bottle in your cellar."}
        confirmLabel="Confirm add" actionable={!stale} onNotNow={onClose}
        onConfirm={() => {
          if (addToCellar(wineId, location).ok) onAdded();
          else setRefused(true);
        }}
        footer={<Button className="mt-xs" onClick={() => {
          setReview(false);
          if (stale) setLocation(slots[0]?.label ?? "");
          setRefused(false);
        }}>Edit details</Button>} />
    );
  }
  return (
    <section className="grid min-w-0 gap-md">
      <h1 className="font-display text-heading-sm">Add a bottle</h1>
      {slots.length ? (
        <>
          <label className="grid min-w-0 gap-xs text-body-sm">Wine
            <select className={`w-full ${field}`} value={wineId} onChange={(event) => setWineId(event.target.value)}>
              {WINE_LIST.map((wine) => <option key={wine.wineId} value={wine.wineId}>{wineLabel(wine)}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-xs text-body-sm">Available slot
            <select className={`w-full ${field}`} value={location} onChange={(event) => setLocation(event.target.value)}>
              {slots.map((slot) => <option key={slot.label}>{slot.label}</option>)}
            </select>
          </label>
          <Button tone="primary" onClick={() => setReview(true)}>Review bottle</Button>
        </>
      ) : <p>Every cellar slot is occupied.</p>}
      <Button onClick={onClose}>Cancel</Button>
    </section>
  );
}
