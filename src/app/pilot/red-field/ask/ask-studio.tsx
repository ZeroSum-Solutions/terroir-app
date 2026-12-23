"use client";

import Link from "next/link";
import { LayoutGroup, motion, MotionConfig } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { BrandMark } from "@/components/terroir-ui/brand/brand-mark";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import { sampleCellar } from "../../sample/sample-cellar";
import type { Change } from "../../sample/stock";
import type { TourWine } from "../../sample/types";
import { Bottle, photoFor } from "../bottle";
import { bottles } from "../model";
import { RedButton } from "../parts";
import { AskBar } from "./ask-bar";
import { AskHome, PersonaPicker } from "./ask-home";
import { ASK_PERSONAS, aboutPour, aboutWindow, opening, reply, suggestions, type AskPersona, type Reply } from "./ask-model";
import { AskPiece, bigNumber } from "./ask-piece";
import "../red-field.css";

type Turn = { id: number; question: string; reply: Reply; done?: Change; picked?: string };

const receipt = ({ action, receipt: words, next, wine }: Change) => ({
  lead: `${words}.`,
  detail: action === "open" ? `${wine.name} ${wine.vintage}, with ${bottles(next.bottles)} still sealed.` : `${wine.name} ${wine.vintage}, bin ${wine.bin}.`,
});

/**
 * One surface for everyone. A person says who they are, and the screen becomes
 * what they ask for. Sample wines only: changes stay in memory, and each one
 * is shown and confirmed first.
 */
export function AskStudio({ currentYear, initialPersona }: { currentYear: number; initialPersona: AskPersona | null }) {
  const [wines, setWines] = useState<TourWine[]>(() => sampleCellar(currentYear));
  const [persona, setPersona] = useState(initialPersona);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [recent, setRecent] = useState<Change | null>(null);
  // Counts each arrival at a first screen that someone asked for, so focus follows them there.
  const [arrivals, setArrivals] = useState(0);
  const latest = useRef<HTMLElement>(null), main = useRef<HTMLElement>(null);
  const reduced = useTerroirReducedMotion();
  const last = turns.at(-1);

  // The newest answer takes the whole screen; earlier ones stay above it.
  const lastId = last?.id;
  useEffect(() => {
    if (lastId === undefined) return;
    latest.current?.scrollIntoView?.({ behavior: reduced || lastId === 1 ? "auto" : "smooth", block: "start" });
    latest.current?.focus({ preventScroll: true });
  }, [lastId, reduced]);

  useEffect(() => { if (arrivals > 0) main.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true }); }, [arrivals]);

  const pick = (next: AskPersona | null) => {
    setPersona(next);
    setTurns([]);
    setArrivals((count) => count + 1);
    window.scrollTo({ top: 0 });
    window.history.replaceState(null, "", next ? `?as=${next}` : window.location.pathname);
  };
  const say = (question: string, answer: Reply) => setTurns((items) => [...items, { id: (items.at(-1)?.id ?? 0) + 1, question, reply: answer }]);
  const ask = (question: string) => { if (persona) say(question, reply(question, wines, persona, currentYear)); };
  const show = (wine: TourWine) => {
    const name = `${wine.name} ${wine.vintage}`;
    if (persona === "serve") say(`Pour the ${name}`, aboutPour(wine));
    else if (persona === "collect") say(`When should I open the ${name}?`, aboutWindow(wine, currentYear));
    else ask(`How many ${name} do I have?`);
  };
  const settle = (turn: Turn, change: Change | undefined) => setTurns((items) => items.map((item) => item.id === turn.id ? { ...item, done: change, picked: (change ?? turn.done)?.wine.id } : item));
  // The button that was pressed is gone, so focus goes to the newest answer.
  const refocus = () => queueMicrotask(() => latest.current?.focus({ preventScroll: true }));
  const confirm = (turn: Turn, change: Change) => {
    setWines((items) => items.map((item) => item.id === change.next.id ? change.next : item));
    setRecent(change);
    settle(turn, change);
    refocus();
  };
  // A change can be undone until that wine changes again.
  const undoable = (change: Change | null | undefined): change is Change => Boolean(change) && wines.includes(change!.next);
  const undo = (change: Change, turn?: Turn) => {
    setWines((items) => items.map((item) => item.id === change.wine.id ? change.wine : item));
    setRecent(null);
    if (turn) { settle(turn, undefined); refocus(); } else setArrivals((count) => count + 1);
  };
  const spoken = last ? last.done ? receipt(last.done) : last.reply : null;

  const ideas = persona ? suggestions(persona, wines, currentYear) : [];

  return (
    <MotionConfig reducedMotion={reduced ? "always" : "never"}>
    <div data-look="red-field" data-chrome="own" className="min-h-dvh">
      <p role="status" className="sr-only">{spoken ? `${spoken.lead} ${spoken.detail ?? ""}` : ""}</p>
      <header className={cn("inset-x-0 top-0 z-20 mx-auto flex max-w-[90rem] items-center justify-between px-5 pb-2 pt-[calc(1rem+env(safe-area-inset-top))] lg:px-10 lg:pt-6", turns.length > 0 ? "fixed bg-(--rf-field)" : "absolute")}>
        <p className="flex min-h-11 items-center gap-3"><Link href="/pilot" aria-label="Terroir, leave the tour" className="flex min-h-11 items-center gap-2"><BrandMark state="arrive" /><span className="rf-display text-2xl font-extrabold tracking-tight">Terroir</span></Link><span className="text-[15px] font-medium text-(--rf-soft)">Sample wines</span></p>
        {persona ? <button type="button" aria-label={turns.length > 0 ? "Start over" : `${ASK_PERSONAS[persona].short}. Change who is asking`} onClick={() => pick(turns.length > 0 ? persona : null)} className="min-h-11 text-[15px] font-semibold underline decoration-1 underline-offset-4">{turns.length > 0 ? "Start over" : ASK_PERSONAS[persona].short}</button> : null}
      </header>
      {persona && persona !== "discover" && turns.length === 0 && undoable(recent) ? <p className="absolute inset-x-5 top-[calc(3.75rem+env(safe-area-inset-top))] z-20 mx-auto flex max-w-[87.5rem] items-center gap-3 text-[15px] font-medium lg:inset-x-10 lg:top-20">
        {receipt(recent).lead}<button type="button" onClick={() => undo(recent)} className="min-h-11 font-semibold underline underline-offset-4">Undo</button>
      </p> : null}
      <main ref={main}>
        <LayoutGroup>
          {!persona ? <PersonaPicker onPick={pick} /> : turns.length === 0 ? <AskHome key={persona} persona={persona} start={opening(persona, wines, currentYear)} onWine={show} onDish={(dish) => ask(`What goes with ${dish.toLowerCase()}?`)} /> : null}
          {persona && turns.length > 0 ? <div className="mx-auto max-w-[90rem] px-5 pt-[calc(4.25rem+env(safe-area-inset-top))] lg:px-10 lg:pt-20">
            <h1 className="sr-only">Ask Terroir</h1>
            {turns.map((turn) => {
              const now = turn.id === lastId;
              const words = turn.done ? receipt(turn.done) : turn.reply;
              return (
                <section key={turn.id} ref={now ? latest : undefined} tabIndex={-1} aria-label={turn.question} className={now ? "flex min-h-[calc(100dvh-4.25rem-env(safe-area-inset-top))] scroll-mt-[calc(4.25rem+env(safe-area-inset-top))] flex-col pb-[calc(6.25rem+env(safe-area-inset-bottom))] pt-3 outline-none! lg:min-h-[calc(100dvh-5rem)] lg:scroll-mt-20 lg:pb-32" : "border-b border-black/15 py-5"}>
                  <p className="text-[15px] font-medium text-(--rf-soft) [overflow-wrap:anywhere]">{turn.question}</p>
                  <motion.div key={turn.done ? "done" : "asked"} initial={reduced || !now ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}>
                    <h2 className={now ? "rf-display mt-1 max-w-[20ch] text-balance text-[2rem] font-bold leading-[1.02] tracking-tight lg:text-6xl" : "mt-1 text-lg font-semibold"}>{words.lead}</h2>
                    {now && words.detail ? <p className="mt-2 max-w-[42ch] text-[17px] leading-snug text-(--rf-soft)">{words.detail}</p> : null}
                  </motion.div>
                  {now && turn.done ? <Done change={turn.done} undo={undoable(turn.done) ? () => undo(turn.done!, turn) : undefined} /> : null}
                  {!now && undoable(turn.done) ? <button type="button" onClick={() => undo(turn.done!, turn)} className="min-h-11 text-[15px] font-semibold underline underline-offset-4">Undo</button> : null}
                  {now && !turn.done && turn.reply.piece === "words" ? <ul aria-label="Ideas to ask" className="mt-auto divide-y divide-black/15 lg:max-w-[40rem]">{ideas.map((idea) => <li key={idea}><button type="button" onClick={() => ask(idea)} className="rf-display flex min-h-16 w-full items-center text-left text-xl font-bold leading-tight tracking-tight transition hover:text-(--rf-red) active:text-(--rf-red) lg:text-3xl">{idea}</button></li>)}</ul> : null}
                  {now && !turn.done ? <AskPiece key={turn.picked} picked={turn.picked} reply={turn.reply} wines={wines} persona={persona} currentYear={currentYear} onConfirm={(change) => confirm(turn, change)} onWine={(wine) => ask(`How many ${wine.name} ${wine.vintage} do I have?`)} /> : null}
                </section>
              );
            })}
          </div> : null}
        </LayoutGroup>
      </main>
      {persona ? <AskBar hint={ASK_PERSONAS[persona].hint} ideas={ideas} onAsk={ask} /> : null}
    </div>
    </MotionConfig>
  );
}

function Done({ change, undo }: { change: Change; undo?: () => void }) {
  const pour = change.action === "pour" || change.action === "open";
  const left = pour ? change.next.remaining : change.next.bottles;
  return (
    <div className="mt-auto grid grid-cols-[1fr_auto] items-end gap-3 lg:grid-cols-[1fr_auto_22rem] lg:gap-14">
      <p>
        <span className={cn(bigNumber(`${left}`), "text-(--rf-red)")}>{left}</span>
        <span className="mt-2 block text-lg font-semibold leading-tight">{pour ? "ml left" : change.next.bottles === 1 ? "bottle left" : "bottles left"}</span>
      </p>
      <motion.div layoutId={`bottle-${change.wine.id}`}><Bottle eager photo={photoFor(change.wine.colour, change.wine.id)} className="h-[41svh] w-auto max-w-none [@media(max-height:640px)]:h-[30svh] lg:h-[52svh]" /></motion.div>
      {undo ? <RedButton tone="field" onClick={undo} className="col-span-2 min-h-14 rounded-full bg-(--rf-white) px-7 text-[17px] lg:col-span-1">Undo</RedButton> : null}
    </div>
  );
}
