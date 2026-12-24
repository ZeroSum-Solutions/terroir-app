"use client";

import { motion } from "motion/react";
import type { StaticImageData } from "next/image";
import type { ReactNode } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import { Bottle } from "./bottle";
import { CountUp } from "./parts";

/* The number and the bottles share the first row, so the bottles stand in front of it; the card has a row of its own and nothing covers it. */
const HERO = "relative isolate grid min-h-[calc(100svh-65px)] grid-cols-[minmax(0,1fr)] grid-rows-[1fr_auto] overflow-clip bg-(--rf-field) pt-6 pb-[calc(92px+env(safe-area-inset-bottom))] [container-type:inline-size] lg:min-h-dvh lg:pb-8 lg:pt-10";
const ROW = "rf-scroll z-10 col-start-1 row-start-1 mb-3 flex snap-x items-end gap-7 self-end overflow-x-auto overflow-y-hidden px-[8cqw] xl:row-end-3 lg:mb-0 lg:gap-[3cqw] lg:pl-[56cqw] lg:pr-10";
/** On a phone the shelf scrolls. On a wide screen three bottles stand whole in the 44% beside the number: 0.78 of their height, and two gaps. */
const HEIGHT = "h-[40svh] w-auto max-w-none [@media(max-height:640px)]:h-[26svh] lg:h-[min(78svh,calc(48cqw-3.25rem))]!";
/** Kept above the tab pill when a wrapped venue name or a notice pushes the page down. A short window scrolls to it instead. */
const CARD = "col-start-1 row-start-2 sticky bottom-[calc(92px+env(safe-area-inset-bottom))] z-20 mx-4 rounded-[28px] bg-(--rf-white) p-4 [@media(max-height:640px)]:static lg:static lg:mx-10 lg:w-[420px] lg:p-5";

/** The number fills the width whatever its length. */
const NUMBER_SIZE = ["text-[min(74cqw,60svh)] lg:text-[min(40cqw,68svh)]", "text-[min(52cqw,60svh)] lg:text-[min(36cqw,60svh)]", "text-[min(37cqw,60svh)] lg:text-[min(27cqw,60svh)]", "text-[min(29cqw,60svh)] lg:text-[min(21cqw,60svh)]", "text-[24cqw] lg:text-[17cqw]", "text-[20cqw] lg:text-[14cqw]", "text-[16cqw] lg:text-[11cqw]"];
const numberSize = (value: number) => NUMBER_SIZE[Math.min(6, Math.max(0, value.toLocaleString("en-US").length - 2))];

/** The whole cellar in one number, the bottles standing in front of it, and one card with the next step. */
export function CellarHero({ total, label, decor, card }: {
  /** Null when the records do not settle it. */
  total: number | null; label: string; card: ReactNode;
  /** Bottles that name no wine: stock records hold no colour. */
  decor: readonly StaticImageData[];
}) {
  const reduced = useTerroirReducedMotion();
  return (
    <section className={HERO}>
      <h1 tabIndex={-1} className="z-0 col-start-1 row-start-1 self-start pl-5 lg:pl-10">
        <span className="block text-base font-semibold lg:text-xl">{label}</span>
        {total === null ? <span className="rf-display mt-2 block text-[17cqw] font-extrabold leading-none tracking-tight lg:text-[10cqw]">Not known</span> : <span className={cn(numberSize(total), "rf-display -ml-[0.04em] mt-2 block font-extrabold leading-[0.8] tracking-[-0.03em] text-(--rf-red)")}><CountUp value={total} /></span>}
      </h1>
      <div aria-hidden="true" className={ROW}>{decor.map((photo, index) => (
        <motion.span key={photo.src} className={cn("shrink-0", index > 2 && "lg:hidden")} initial={reduced ? false : { y: 90, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
          transition={{ type: "spring", stiffness: 120, damping: 20, delay: index * 0.07 }}><Bottle photo={photo} eager className={HEIGHT} /></motion.span>
      ))}</div>
      <div className={CARD}>{card}</div>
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
