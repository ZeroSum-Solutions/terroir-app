"use client";

import { motion } from "motion/react";
import { useState } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import type { TourWine } from "../../tour/types";
import { Bottle, photoFor } from "../bottle";
import red from "../media/red.webp";
import red2 from "../media/red2.webp";
import rose from "../media/rose.webp";
import sparkling from "../media/sparkling.webp";
import white from "../media/white.webp";
import { ASK_PERSONAS, dish, PERSONA_ORDER, type AskPersona, type Opening } from "./ask-model";

const SPRING = { type: "spring", stiffness: 120, damping: 20 } as const;
const TITLE = "rf-display text-balance text-[clamp(2.75rem,13vw,4rem)] font-extrabold leading-[0.95] tracking-[-0.03em] lg:text-8xl";

const SHELF = [red, white, red2, rose, sparkling];

/** The first screen: who is asking, in their own words. */
export function PersonaPicker({ onPick }: { onPick: (persona: AskPersona) => void }) {
  const reduced = useTerroirReducedMotion();
  return (
    <section className="relative isolate mx-auto flex min-h-dvh max-w-[90rem] flex-col bg-(--rf-field) px-5 pb-8 pt-24 lg:px-10 lg:pt-36">
      <h1 className={TITLE}>What brings you here?</h1>
      <div aria-hidden="true" className="mt-auto flex items-end justify-between pt-6 mix-blend-multiply lg:absolute lg:bottom-10 lg:right-10 lg:gap-8">
        {SHELF.map((photo, index) => <motion.span key={photo.src} initial={reduced ? false : { y: 60, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ ...SPRING, delay: index * 0.06 }}><Bottle eager photo={photo} className="h-[27svh] w-auto max-w-none lg:h-[52svh]" /></motion.span>)}
      </div>
      <ul className="divide-y divide-black/15 border-t border-black/15 lg:mt-auto lg:w-[40%] lg:border-t-0">
        {PERSONA_ORDER.map((id) => <li key={id}>
          <button type="button" onClick={() => onPick(id)} className="rf-display flex min-h-[70px] w-full items-center text-left text-[1.75rem] font-bold leading-tight tracking-tight transition hover:translate-x-2 hover:text-(--rf-red) active:text-(--rf-red) lg:min-h-20 lg:text-4xl">{ASK_PERSONAS[id].choice}</button>
        </li>)}
      </ul>
    </section>
  );
}

const facts: Record<Exclude<AskPersona, "discover">, (wine: TourWine) => string> = {
  serve: (wine) => `${wine.remaining} ml`,
  run: (wine) => wine.bottles === 0 ? "None left" : `${wine.bottles} left`,
  collect: (wine) => `To ${wine.until}`,
};

/** One question, and the few things that answer it. Nothing else is on the screen. */
export function AskHome({ persona, start, onWine, onDish }: {
  persona: AskPersona; start: Opening; onWine: (wine: TourWine) => void; onDish: (dish: string) => void;
}) {
  const reduced = useTerroirReducedMotion();
  const [near, setNear] = useState(0);
  const { title } = ASK_PERSONAS[persona];
  const enter = (index: number) => ({ initial: reduced ? false as const : { y: 60, opacity: 0 }, animate: { y: 0, opacity: 1 }, transition: { ...SPRING, delay: Math.min(index, 5) * 0.06 } });

  if (persona === "discover") {
    const wine = start.wines[near] ?? start.wines[0];
    return (
      <section className="relative isolate mx-auto flex min-h-dvh max-w-[90rem] flex-col overflow-hidden bg-(--rf-field) px-5 pb-32 pt-28 lg:px-10 lg:pt-36">
        <h1 className={TITLE}>{title}</h1>
        {wine ? <motion.div key={wine.id} aria-hidden="true" className="pointer-events-none absolute -right-6 bottom-28 -z-10 mix-blend-multiply lg:right-24" initial={reduced ? false : { x: 60, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={SPRING}>
          <Bottle eager photo={photoFor(wine.colour, wine.id)} className="h-[52svh] w-auto max-w-none lg:h-[66svh]" />
        </motion.div> : null}
        <ul className="mt-auto w-[68%] pt-10 lg:w-1/2">
          {start.wines.map((item, index) => <motion.li key={item.id} {...enter(index)}>
            <button type="button" onClick={() => onDish(dish(item))} onPointerEnter={() => setNear(index)} onFocus={() => setNear(index)}
              className="rf-display flex min-h-14 w-full items-center py-2 text-left text-2xl font-bold leading-[1.05] tracking-tight transition hover:text-(--rf-red) active:text-(--rf-red) lg:text-4xl">{dish(item)}</button>
          </motion.li>)}
        </ul>
      </section>
    );
  }
  const fact = facts[persona];
  return (
    <section className="relative isolate mx-auto flex min-h-dvh max-w-[90rem] flex-col bg-(--rf-field) pb-28 pt-28 lg:pt-36">
      <h1 className={cn(TITLE, "px-5 lg:px-10")}>{title}</h1>
      {start.wines.length === 0 ? <p className="mt-6 px-5 text-xl text-(--rf-soft) lg:px-10">{persona === "serve" ? "Nothing is open yet." : persona === "run" ? "Nothing is running low." : "Nothing is ready yet."}</p> : null}
      <ul aria-label={persona === "serve" ? "Open bottles" : persona === "run" ? "Running low" : "Ready to open"} className="rf-scroll mt-auto flex snap-x scroll-px-5 items-end gap-8 overflow-x-auto overflow-y-hidden px-5 pt-8 lg:gap-14 lg:px-10">
        {start.wines.map((wine, index) => <li key={wine.id} className="shrink-0 snap-start">
          <button type="button" onClick={() => onWine(wine)} className="group block w-[34vw] max-w-[150px] text-left lg:w-[170px] lg:max-w-none">
            <motion.span {...enter(index)} layoutId={`bottle-${wine.id}`} className="block mix-blend-multiply"><Bottle eager={index < 4} photo={photoFor(wine.colour, wine.id)} className="mx-auto h-[42svh] w-auto max-w-none transition-transform duration-500 group-hover:-translate-y-2 lg:h-[46svh]" /></motion.span>
            <span className={cn("rf-display mt-4 block text-3xl font-extrabold tabular-nums tracking-tight", index === 0 ? "text-(--rf-red)" : "")}>{fact(wine)}</span>
            <span className="mt-1 block truncate text-[15px] font-medium text-(--rf-soft)">{wine.name} {wine.vintage}</span>
          </button>
        </li>)}
      </ul>
    </section>
  );
}
