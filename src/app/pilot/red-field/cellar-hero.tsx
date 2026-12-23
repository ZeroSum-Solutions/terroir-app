"use client";

import { motion } from "motion/react";
import type { StaticImageData } from "next/image";
import type { ReactNode } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import { Bottle } from "./bottle";
import { CountUp } from "./parts";

export type HeroBottle = { id: string; name: string; detail: string; photo: StaticImageData };
const ROW = "rf-scroll absolute inset-x-0 bottom-[calc(256px+env(safe-area-inset-bottom))] z-10 flex snap-x items-end gap-7 overflow-x-auto overflow-y-hidden px-[8cqw] lg:bottom-0 lg:gap-[4cqw] lg:pb-5 lg:pl-[56cqw]";
const HEIGHT = "h-[40svh] w-auto max-w-none lg:h-[78svh]";

/** The number fills the width whatever its length. */
const NUMBER_SIZE = ["text-[74cqw] lg:text-[min(40cqw,68svh)]", "text-[52cqw] lg:text-[min(36cqw,60svh)]", "text-[37cqw] lg:text-[min(27cqw,60svh)]", "text-[29cqw] lg:text-[min(21cqw,60svh)]"];
const numberSize = (value: number) => NUMBER_SIZE[Math.min(3, Math.max(0, value.toLocaleString("en-US").length - 2))];

/** The whole cellar in one number, the bottles standing in front of it, and one card with the next step. */
export function CellarHero({ total, label, bottles = [], onBottle, decor, card, className }: {
  /** Null when the records do not settle it. */
  total: number | null; label: string; card: ReactNode; className?: string;
  bottles?: HeroBottle[]; onBottle?: (id: string) => void;
  /** Bottles that name no wine, for a cellar whose wines have no known colour. */
  decor?: readonly StaticImageData[];
}) {
  const reduced = useTerroirReducedMotion();
  return (
    <section className={cn("relative isolate h-dvh min-h-[640px] overflow-hidden bg-(--rf-field) [container-type:inline-size]", className)}>
      <h1 tabIndex={-1} className="outline-none! absolute left-5 top-[76px] z-0 lg:left-10 lg:top-[92px]">
        <span className="block text-base font-semibold lg:text-xl">{label}</span>
        {total === null ? <span className="rf-display mt-2 block text-[17cqw] font-extrabold leading-none tracking-tight lg:text-[10cqw]">Not known</span> : <span className={cn(numberSize(total), "rf-display -ml-[0.04em] mt-2 block font-extrabold leading-[0.8] tracking-[-0.03em] text-(--rf-red)")}><CountUp value={total} /></span>}
      </h1>
      {decor ? <div aria-hidden="true" className={cn(ROW, "lg:pb-8")}>{decor.map((photo, index) => (
        <motion.span key={photo.src} className="shrink-0" initial={reduced ? false : { y: 90, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
          transition={{ type: "spring", stiffness: 120, damping: 20, delay: index * 0.07 }}><Bottle photo={photo} eager className={HEIGHT} /></motion.span>
      ))}</div> : <ul aria-label="Bottles, soonest to open first" className={ROW}>
        {bottles.map((bottle, index) => (
          <motion.li key={bottle.id} className="shrink-0 snap-center" initial={reduced ? false : { y: 90, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 120, damping: 20, delay: Math.min(index, 6) * 0.07 }}>
            <button type="button" onClick={() => onBottle?.(bottle.id)} className="group block text-center">
              <Bottle photo={bottle.photo} eager={index < 4} className={cn(HEIGHT, "mx-auto transition-transform duration-500 group-hover:-translate-y-3")} />
              <span className="mt-2 block text-sm font-semibold leading-tight">{bottle.name}</span>
              <span className="block text-[13px] leading-tight text-(--rf-soft)">{bottle.detail}</span>
            </button>
          </motion.li>
        ))}
      </ul>}
      <div className="absolute inset-x-4 bottom-[calc(92px+env(safe-area-inset-bottom))] z-20 rounded-[28px] bg-(--rf-white) p-4 lg:inset-x-auto lg:bottom-8 lg:left-10 lg:w-[420px] lg:p-5">{card}</div>
    </section>
  );
}

export function HeroFigures({ label, value, note, noteLabel }: { label: string; value: string; note: string; noteLabel: string }) {
  return (
    <div className="flex items-end justify-between gap-3 px-1">
      <p className="text-sm text-(--rf-soft)">{label}<span className="rf-display block text-3xl font-bold tabular-nums tracking-tight text-(--rf-ink) lg:text-4xl">{value}</span></p>
      <p className="text-right text-sm text-(--rf-soft)"><span className="block text-base font-semibold text-(--rf-ink)">{note}</span>{noteLabel}</p>
    </div>
  );
}
