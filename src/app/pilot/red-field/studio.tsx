"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { sampleCellar, SAMPLE_VENUE } from "../sample/sample-cellar";
import { proposal, type Change } from "../sample/stock";
import type { StockAction, TourColour, TourWine } from "../sample/types";
import { usd } from "../sample/windows";
import { photoFor } from "./bottle";
import { CellarHero, HeroFigures } from "./cellar-hero";
import { bottles, COLOURS, openingOrder, RED_SCREENS, stateAt, sum, type RedScreen } from "./model";
import { RedButton, RedSheet, type SheetTone } from "./parts";
import { PourScreen } from "./pour-screen";
import { RackTiles } from "./rack-tiles";
import { WindowScreen } from "./window-screen";
import "./red-field.css";

const LABELS: Record<RedScreen, string> = { cellar: "Cellar", open: "Open", racks: "Racks", pour: "Pour" };
const TONES: Record<TourColour, SheetTone> = { red: "red", white: "white", sparkling: "white", rose: "pink" };
const QUESTIONS: Partial<Record<StockAction, string>> = { drink: "Open this bottle?" };

type Sheet = { kind: "change"; change: Change } | { kind: "rack"; colour: TourColour } | { kind: "wines" | "glasses" | "sealed" };

/**
 * The Red Field screens on the sample cellar. Everything works, in memory: a
 * change is shown first, then applied on every screen once it is confirmed.
 */
export function RedFieldStudio({ currentYear, initialScreen }: { currentYear: number; initialScreen: RedScreen }) {
  const [wines, setWines] = useState<TourWine[]>(() => sampleCellar(currentYear));
  const [screen, setScreen] = useState(initialScreen);
  const order = openingOrder(wines, currentYear);
  const [chosen, setChosen] = useState<string | null>(null);
  const [pouring, setPouring] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(""), 6000);
    return () => window.clearTimeout(timer);
  }, [said]);

  const wine = wines.find((item) => item.id === chosen) ?? order[0] ?? wines[0];
  const open = wines.filter((item) => item.remaining > 0);
  const glass = open.find((item) => item.id === pouring) ?? open[0];
  const sealed = wines.filter((item) => item.glass > 0 && item.remaining === 0 && item.bottles > 0);
  const total = sum(wines, (item) => item.bottles);
  const past = sum(wines.filter((item) => stateAt(item, currentYear) === "past"), (item) => item.bottles);

  const go = (next: RedScreen) => {
    setScreen(next);
    setSaid("");
    window.scrollTo({ top: 0 });
    window.history.replaceState(null, "", next === "cellar" ? window.location.pathname : `?screen=${next}`);
  };
  const show = (id: string) => { setChosen(id); setSheet(null); go("open"); };
  const propose = (id: string, kind: StockAction, amount: number) => {
    const change = proposal(wines, id, kind, amount);
    if (change) setSheet({ kind: "change", change });
  };
  const confirm = (change: Change) => {
    // Keep the wine on screen after its count changes, even when another now comes first.
    if (change.action === "drink") setChosen(change.wine.id); else setPouring(change.wine.id);
    setWines((items) => items.map((item) => item.id === change.next.id ? change.next : item));
    setSaid(`${change.receipt}: ${change.wine.name}. ${change.action === "pour" ? `${change.next.remaining} ml left.` : `${bottles(change.next.bottles)} left.`}`);
    setSheet(null);
  };
  const list = (items: TourWine[], detail: (item: TourWine) => string, pick: (id: string) => void) => (
    <ul className="rf-scroll -mx-2 mt-4 min-h-24 divide-y divide-black/15 overflow-y-auto">
      {items.map((item) => <li key={item.id}>
        <button type="button" onClick={() => pick(item.id)} className="flex min-h-14 w-full items-center justify-between gap-4 rounded-xl px-2 py-3 text-left text-lg font-semibold transition hover:bg-black/10">
          <span>{item.name} {item.vintage}</span><span className="shrink-0 tabular-nums">{detail(item)}</span>
        </button>
      </li>)}
    </ul>
  );
  const shut = <RedButton className="mt-4 w-full shrink-0 hover:bg-black/75" onClick={() => setSheet(null)}>Close</RedButton>;

  return (
    <div data-look="red-field" data-chrome="own" className="min-h-dvh">
      <main>
        {screen === "cellar" ? null : <p className={cn("absolute left-5 top-[calc(0.375rem+env(safe-area-inset-top))] z-30 text-[13px] font-semibold leading-none lg:left-10 lg:top-9 lg:text-base", screen === "open" ? "" : "text-(--rf-soft)")}>Sample wines</p>}
        {screen === "cellar" ? <>
          <div className="absolute inset-x-5 top-4 z-30 flex items-center justify-between lg:inset-x-10 lg:top-6">
            <p className="rf-display text-2xl font-extrabold tracking-tight">Terroir</p>
            <p className="flex h-11 items-center gap-2 rounded-full bg-(--rf-white) px-4 text-sm font-semibold"><span aria-hidden="true" className="size-2 rounded-full bg-(--rf-red)" />{SAMPLE_VENUE}</p>
          </div>
          <CellarHero total={total} label="Bottles in your cellar" onBottle={show}
            bottles={order.map((item) => ({ id: item.id, name: item.name, detail: `${item.vintage}, bin ${item.bin}`, photo: photoFor(item.colour, item.id) }))}
            card={<>
              <HeroFigures label="Worth at list price" value={usd.format(sum(wines, (item) => item.bottles * item.price))} note={bottles(past)} noteLabel="past their window" />
              <div className="mt-4 grid grid-cols-2 gap-2">
                <RedButton onClick={() => { setChosen(null); go("open"); }}>What to open</RedButton>
                <RedButton tone="field" onClick={() => go("pour")}>Pour a glass</RedButton>
              </div>
            </>} />
        </> : null}
        {screen === "open" && wine ? <WindowScreen key={wine.id} wine={wine} currentYear={currentYear} onChange={() => setSheet({ kind: "wines" })} onOpenOne={() => propose(wine.id, "drink", 1)} /> : null}
        {screen === "racks" ? <section className="px-4 pb-32 pt-10 lg:px-10 lg:pb-16 lg:pt-28">
          <h1 tabIndex={-1} className="rf-display outline-none! px-1 text-5xl font-extrabold leading-[0.95] tracking-tight lg:text-8xl">Your racks</h1>
          <RackTiles onOpen={(id) => setSheet({ kind: "rack", colour: id as TourColour })} tiles={COLOURS.map(({ id, label }) => {
            const items = wines.filter((item) => item.colour === id);
            const photos = [...new Set(items.map((item) => photoFor(id, item.id)))];
            return { id, label, count: sum(items, (item) => item.bottles), photos };
          })} />
        </section> : null}
        {screen === "pour" ? <PourScreen key={glass?.id ?? "none"} wine={glass} others={open.length - (glass ? 1 : 0) + sealed.length} onPour={(ml) => glass && propose(glass.id, "pour", ml)} onChange={() => setSheet({ kind: "glasses" })} onOpen={() => setSheet({ kind: "sealed" })} /> : null}
      </main>

      <p role="status" className={cn("pointer-events-none fixed inset-x-0 top-20 z-50 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-2xl bg-(--rf-ink) px-5 py-3 text-[15px] font-semibold text-(--rf-white) transition-opacity lg:top-24", said ? "" : "opacity-0")}>{said}</p>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 mx-auto flex w-[calc(100%-2rem)] max-w-[400px] justify-between rounded-full border border-white/60 bg-white/75 p-1.5 shadow-[0_8px_30px_rgba(11,10,10,0.14)] backdrop-blur-xl lg:bottom-auto lg:top-5">
        {RED_SCREENS.map((id) => <button key={id} type="button" aria-current={screen === id ? "page" : undefined} onClick={() => go(id)}
          className="h-12 flex-1 rounded-full text-sm font-semibold transition hover:bg-black/10 active:scale-95 aria-[current=page]:bg-(--rf-ink) aria-[current=page]:text-(--rf-white)">{LABELS[id]}</button>)}
      </nav>

      {sheet?.kind === "change" ? <RedSheet title={QUESTIONS[sheet.change.action] ?? sheet.change.title} close={() => setSheet(null)}>
        <p className="mt-2 text-lg text-(--rf-soft)">{sheet.change.wine.name} {sheet.change.wine.vintage}, bin {sheet.change.wine.bin}. {sheet.change.summary}. {sheet.change.action === "drink" ? `Good with ${sheet.change.wine.pairing.toLowerCase()}.` : ""}</p>
        <div className="mt-5 grid grid-cols-2 gap-2"><RedButton tone="red" onClick={() => confirm(sheet.change)}>Confirm</RedButton><RedButton tone="field" onClick={() => setSheet(null)}>Cancel</RedButton></div>
      </RedSheet> : null}
      {sheet?.kind === "rack" ? <RedSheet tone={TONES[sheet.colour]} close={() => setSheet(null)}
        title={`${COLOURS.find((item) => item.id === sheet.colour)?.label}, ${bottles(sum(wines.filter((item) => item.colour === sheet.colour), (item) => item.bottles))}`}>
        {list(wines.filter((item) => item.colour === sheet.colour), (item) => `${item.bottles} in ${item.bin}`, show)}{shut}
      </RedSheet> : null}
      {sheet?.kind === "wines" ? <RedSheet title="Soonest to open" close={() => setSheet(null)}>{list(order, (item) => stateAt(item, currentYear) === "young" ? `From ${item.from}` : `To ${item.until}`, show)}{shut}</RedSheet> : null}
      {sheet?.kind === "glasses" ? <RedSheet title="Open bottles" close={() => setSheet(null)}>
        {list(open, (item) => `${item.remaining} ml`, (id) => { setPouring(id); setSaid(""); setSheet(null); })}
        {sealed.length > 0 ? <RedButton tone="field" className="mt-4 w-full shrink-0" onClick={() => setSheet({ kind: "sealed" })}>Open another</RedButton> : null}{shut}
      </RedSheet> : null}
      {sheet?.kind === "sealed" ? <RedSheet title="Open for the glass" close={() => setSheet(null)}>{list(sealed, (item) => `${item.bottles} sealed`, (id) => propose(id, "open", 1))}{shut}</RedSheet> : null}
    </div>
  );
}
