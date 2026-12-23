"use client";

import { animate, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import type { TourWine } from "../sample/types";
import { Bottle, photoFor } from "./bottle";
import { bottles, ripeness, stateAt, windowWords, yearRange } from "./model";
import { RedButton } from "./parts";

/** One wine across its years. Drag the year and the red comes down as the wine ripens. */
export function WindowScreen({ wine, currentYear, onOpenOne, onChange }: {
  wine: TourWine; currentYear: number; onOpenOne: () => void; onChange: () => void;
}) {
  const { start, end } = yearRange(wine, currentYear);
  const reduced = useTerroirReducedMotion();
  const [year, setYear] = useState(currentYear);
  // The arrival passes through other years without anyone choosing one.
  const [chose, setChose] = useState(false);
  const run = useRef<{ stop: () => void } | null>(null);
  // Arrive by travelling from the first year to this one, unless motion is unwanted or someone takes over.
  useEffect(() => {
    if (reduced || start === currentYear) return;
    const travel = animate(start, currentYear, { duration: 1.1, ease: [0.65, 0, 0.35, 1], onUpdate: (value) => setYear(Math.round(value)) });
    run.current = travel;
    return () => travel.stop();
  }, [reduced, start, currentYear]);
  const at = (value: number) => ((value - start) / (end - start)) * 100;
  const words = windowWords(wine, year);
  const now = !chose || year === currentYear;
  const settle = () => { run.current?.stop(); if (!chose) setYear(currentYear); };
  return (
    <section className="relative isolate h-dvh min-h-[640px] overflow-hidden bg-(--rf-field)">
      <motion.div aria-hidden="true" className="absolute inset-0 -z-10 origin-top bg-(--rf-red)" initial={false}
        animate={{ scaleY: ripeness(wine, year, start) }} transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 170, damping: 28 }} />
      <motion.div key={wine.id} className="absolute bottom-[calc(176px+env(safe-area-inset-bottom))] right-4 z-0 lg:bottom-[132px] lg:right-[13vw]"
        initial={reduced ? false : { y: 120, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ type: "spring", stiffness: 110, damping: 20 }}>
        <Bottle eager photo={photoFor(wine.colour, wine.id)} className="h-[min(54svh,112vw)] w-auto max-w-none lg:h-[74svh]" />
      </motion.div>
      <div className="absolute left-5 top-6 z-10 lg:left-10 lg:top-[100px]">
        <h1 tabIndex={-1} className="rf-display outline-none! max-w-[calc(100vw-10.75rem)] text-2xl leading-tight lg:max-w-none font-bold tracking-tight lg:text-4xl">{wine.name} {wine.vintage}</h1>
        <p className="mt-1 text-base font-medium lg:text-lg">{wine.bottles > 0 ? `${bottles(wine.bottles)} in bin ${wine.bin}` : `None left in bin ${wine.bin}`}</p>
        <p aria-hidden="true" className="rf-display -ml-[0.04em] mt-5 text-[27vw] font-extrabold leading-[0.8] tracking-[-0.03em] tabular-nums lg:mt-[3svh] lg:text-[min(23vw,40svh,calc((100svh-32rem)*1.2))]">{year}</p>
      </div>
      <button type="button" onClick={onChange} className="absolute right-5 top-5 z-10 min-h-11 rounded-full bg-(--rf-white) px-4 text-sm font-semibold transition hover:bg-(--rf-ink) hover:text-(--rf-white) active:scale-95 lg:right-10 lg:top-6">Change wine</button>
      <div className="absolute bottom-[calc(190px+env(safe-area-inset-bottom))] left-5 z-10 w-[54vw] lg:bottom-[136px] lg:left-10 lg:w-[480px]">
        <p className="rf-display text-4xl font-bold leading-none tracking-tight lg:text-6xl">{words.title}</p>
        <p className="mt-3 text-base font-medium leading-snug lg:text-xl">{words.text}</p>
        <div className="mt-4 min-h-12">
          {now ? <RedButton onClick={onOpenOne} disabled={wine.bottles === 0} className="hover:bg-(--rf-white) hover:text-(--rf-ink)">{stateAt(wine, currentYear) === "young" ? "Open one anyway" : "Open one"}</RedButton>
            : <RedButton tone="field" onClick={() => { setChose(false); setYear(currentYear); }} className="bg-(--rf-white)">Back to {currentYear}</RedButton>}
        </div>
      </div>
      <div className="absolute inset-x-5 bottom-[calc(92px+env(safe-area-inset-bottom))] z-20 lg:inset-x-10 lg:bottom-8">
        <div className="relative h-11">
          <div aria-hidden="true" className="absolute inset-x-0 top-4 h-3 overflow-hidden rounded-full bg-black/15">
            <div className="absolute inset-y-0 bg-black/30" style={{ left: `${at(wine.from)}%`, right: `${100 - at(wine.until)}%` }} />
            <div className="absolute inset-y-0 left-0 bg-(--rf-ink)" style={{ width: `${at(year)}%` }} />
          </div>
          <input type="range" min={start} max={end} step={1} value={year} aria-label={`Year for ${wine.name}`} aria-valuetext={`${year}. ${words.title}`}
            onPointerDown={settle} onFocus={settle} onChange={(event) => { run.current?.stop(); setChose(true); setYear(Number(event.target.value)); }}
            className="rf-years absolute inset-0 h-11 w-full rounded-full" />
        </div>
        <p aria-hidden="true" className="flex justify-between text-sm font-semibold"><span>{start}</span><span>Best {wine.from}–{wine.until}</span><span>{end}</span></p>
      </div>
    </section>
  );
}
