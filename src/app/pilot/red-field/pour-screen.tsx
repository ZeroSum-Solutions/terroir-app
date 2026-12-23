"use client";

import { motion } from "motion/react";
import Image from "next/image";
import { useState } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { usd } from "../sample/windows";
import type { TourWine } from "../sample/types";
import { Bottle, photoFor } from "./bottle";
import darkPour from "./media/dark-pour.webp";
import darkPourRed from "./media/dark-pour-red.webp";
import { RedButton } from "./parts";

const SIZES = [75, 150, 250] as const;

/** The open bottle on the left, the glass on the right, and what is left after this pour. */
export function PourScreen({ wine, others, onPour, onChange, onOpen }: {
  wine: TourWine | undefined; others: number; onPour: (ml: number) => void; onChange: () => void; onOpen: () => void;
}) {
  const [size, setSize] = useState<number>(150);
  const reduced = useTerroirReducedMotion();
  const left = wine?.remaining ?? 0;
  // A last mouthful smaller than any glass can still be poured.
  const sizes: readonly number[] = left > 0 && left < SIZES[0] ? [left] : SIZES;
  const pour = size <= left ? size : sizes.filter((ml) => ml <= left).at(-1) ?? left;
  return (
    <section className="relative h-dvh min-h-[640px] overflow-hidden bg-(--rf-ink)">
      <div className="absolute inset-0 grid grid-rows-[42fr_58fr] lg:grid-cols-2 lg:grid-rows-1">
        <div className="relative isolate overflow-hidden bg-(--rf-field)">
          <div className="absolute left-5 top-6 z-10 max-w-[13rem] lg:left-10 lg:top-[100px] lg:max-w-[22rem]">
            <h1 tabIndex={-1} className="outline-none! text-base font-semibold text-(--rf-soft) lg:text-lg">{wine ? "Open now" : "Pour a glass"}</h1>
            <p className="rf-display mt-2 text-3xl font-bold leading-[1.02] tracking-tight lg:text-5xl">{wine ? `${wine.name} ${wine.vintage}` : "Nothing is open"}</p>
            {wine ? <p className="mt-2 text-base font-medium lg:text-lg">{wine.remaining} ml left, bin {wine.bin}</p> : null}
          </div>
          {wine ? <motion.div key={wine.id} className="absolute -bottom-[6svh] right-6 lg:bottom-0 lg:right-[36%]" initial={reduced ? false : { y: 80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }} transition={{ type: "spring", stiffness: 120, damping: 20 }}>
            <Bottle eager photo={photoFor(wine.colour, wine.id)} className="h-[44svh] w-auto max-w-none lg:h-[74svh]" />
          </motion.div> : null}
        </div>
        <motion.div className="relative overflow-hidden bg-(--rf-ink)" initial={reduced ? false : { clipPath: "inset(0 100% 0 0)" }} animate={{ clipPath: "inset(0 0% 0 0)" }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}>
          <Image src={wine?.colour === "red" ? darkPourRed : darkPour} alt="" unoptimized className="h-full w-full origin-[75%_100%] scale-[1.3] object-cover object-[78%_20%] lg:scale-100" />
        </motion.div>
      </div>
      <div className="absolute inset-x-4 bottom-[calc(92px+env(safe-area-inset-bottom))] z-20 rounded-[28px] bg-(--rf-white) p-4 lg:inset-x-0 lg:bottom-8 lg:mx-auto lg:w-[460px] lg:p-5">
        {wine ? <>
          <fieldset>
            <legend className="rf-display px-1 text-2xl font-bold tracking-tight lg:text-3xl">How much?</legend>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {sizes.map((ml) => <label key={ml} className="relative flex min-h-12 cursor-pointer items-center justify-center rounded-2xl bg-(--rf-field) text-[15px] font-semibold transition has-checked:bg-(--rf-ink) has-checked:text-(--rf-white) has-disabled:cursor-default has-disabled:opacity-45 has-focus-visible:outline-3 has-focus-visible:outline-offset-3">
                <input type="radio" name="pour-size" className="absolute inset-0 cursor-pointer opacity-0" checked={pour === ml} disabled={ml > left} onChange={() => setSize(ml)} />{ml} ml
              </label>)}
            </div>
          </fieldset>
          <div className="mt-3 flex gap-10 px-1">
            <p className="text-sm text-(--rf-soft)">Left after<span className="rf-display block text-2xl font-bold tabular-nums text-(--rf-ink)">{left - pour} ml</span></p>
            <p className="text-sm text-(--rf-soft)">Price a glass<span className="rf-display block text-2xl font-bold tabular-nums text-(--rf-ink)">{usd.format(wine.glass)}</span></p>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <RedButton tone="red" onClick={() => onPour(pour)}>Pour {pour} ml</RedButton>
            <RedButton tone="field" disabled={others === 0} onClick={onChange}>Other bottles</RedButton>
          </div>
        </> : <>
          <p className="px-1 text-lg text-(--rf-soft)">Open a bottle that you sell by the glass to pour from it.</p>
          <RedButton className="mt-4 w-full" onClick={onOpen}>Choose a bottle</RedButton>
        </>}
      </div>
    </section>
  );
}
