"use client";

import { Minus, Plus } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import { proposal, type Change } from "../../sample/stock";
import type { TourWine } from "../../sample/types";
import { usd } from "../../sample/windows";
import { Bottle, photoFor } from "../bottle";
import { bottles, windowWords, yearRange } from "../model";
import { RedButton } from "../parts";
import { nextMove, tasting, type AskPersona, type Reply } from "./ask-model";

const SPRING = { type: "spring", stiffness: 150, damping: 22 } as const;
const POURS = [75, 150, 250];
const NEXT = "min-h-14 rounded-full text-[17px] hover:bg-black/80";
const ROUND = "grid size-12 place-items-center rounded-full border border-(--rf-edge) bg-(--rf-white) transition motion-safe:active:scale-95 disabled:opacity-45";

type PieceProps = {
  reply: Reply; wines: TourWine[]; persona: AskPersona; currentYear: number;
  /** Applies a change a person has just confirmed. */
  onConfirm: (change: Change) => void;
  onWine: (wine: TourWine) => void;
  /** The bottle to come back to, after a change to it is undone. */
  picked?: string;
};

/** A number large enough to be the answer, and small enough to fit whatever its length. */
export const bigNumber = (text: string) => cn("rf-display -ml-[0.04em] block font-extrabold leading-[0.82] tracking-[-0.04em] tabular-nums", text.length > 3 ? "text-[21vw] lg:text-[10rem]" : "text-[27vw] lg:text-[13rem]");

/** The answer, built for the question: one bottle, one fact and one next move. */
export function AskPiece(props: PieceProps) {
  const { reply, wines } = props;
  const [chosen, setChosen] = useState(props.picked ?? reply.wines[0]);
  const list = reply.wines.map((id) => wines.find((wine) => wine.id === id)).filter((wine) => wine !== undefined);
  if (reply.piece === "words" || list.length === 0) return null;
  if (reply.piece === "rows") return <Rows {...props} list={list} />;
  const wine = list.find((item) => item.id === chosen) ?? list[0];
  const others = list.filter((item) => item.id !== wine.id);
  const next = list[(list.indexOf(wine) + 1) % list.length];
  return (
    <div className="mt-auto pt-6">
      <Feature key={`${wine.id}-${wine.bottles}-${wine.remaining}`} {...props} wine={wine} onNext={others.length > 0 ? () => setChosen(next.id) : undefined} />
      {others.length > 0 ? <ul aria-label="Other bottles" className="rf-scroll -mx-5 mt-4 flex gap-5 overflow-x-auto overflow-y-hidden px-5 lg:mx-0 lg:px-0">
        {others.map((item) => <li key={item.id} className="shrink-0">
          <button type="button" onClick={() => setChosen(item.id)} className="flex h-16 items-center gap-2 text-left text-[15px] font-medium">
            <motion.span layoutId={`bottle-${item.id}`} className="block"><Bottle photo={photoFor(item.colour, item.id)} className="h-16 w-auto max-w-none" /></motion.span>
            {item.name}
          </button>
        </li>)}
      </ul> : null}
    </div>
  );
}

function Feature({ reply, wine, wines, persona, currentYear, onConfirm, onNext }: PieceProps & { wine: TourWine; onNext?: () => void }) {
  const reduced = useTerroirReducedMotion();
  const largest = POURS.filter((ml) => ml <= wine.remaining).at(-1);
  const [ml, setMl] = useState(reply.amount ?? Math.min(150, largest ?? wine.remaining));
  const [count, setCount] = useState(wine.bottles);
  const [year, setYear] = useState(currentYear);
  const [change, setChange] = useState<Change | null>(null);
  // Focus goes to the question, so a held Enter confirms nothing, and comes back on Cancel.
  const asked = useRef<HTMLDivElement>(null), act = useRef<HTMLButtonElement>(null), was = useRef(false);
  useEffect(() => {
    if (change) asked.current?.focus(); else if (was.current) act.current?.focus();
    was.current = change !== null;
  }, [change]);
  const move = nextMove(reply.piece, wine, persona, currentYear);
  const pouring = move?.action === "pour";
  const amount = pouring ? ml : move?.action === "count" ? count : 1;
  const ready = move ? proposal(wines, wine.id, move.action, amount) : null;
  const sizes = pouring ? [...new Set([...POURS, ...(reply.amount ? [reply.amount] : [])])].filter((size) => size <= wine.remaining).sort((a, b) => a - b) : [];
  // A last mouthful smaller than any glass can still be poured.
  if (pouring && sizes.length === 0) sizes.push(wine.remaining);
  const words = windowWords(wine, year);

  const fact = reply.piece === "pour" ? `${wine.remaining}` : reply.piece === "count" ? `${count}` : reply.piece === "window" ? `${year}` : reply.piece === "place" ? wine.bin : null;
  const unit = reply.piece === "pour" ? "ml left" : reply.piece === "count" ? (count === 1 ? "sealed bottle" : "sealed bottles") : reply.piece === "window" ? (year === currentYear ? "This year" : words.title) : reply.piece === "place" ? bottles(wine.bottles) : null;

  return (
    <article aria-label={`${wine.name} ${wine.vintage}`} className="relative grid grid-cols-[1fr_auto] items-end gap-3 lg:grid-cols-[1fr_auto_22rem] lg:gap-14">
      <div className="relative z-10 min-w-0 pb-1">
        {fact ? <p>
          <span className={cn(bigNumber(fact), change ? "" : "text-(--rf-red)")}>{fact}</span>
          <span className="mt-2 block text-lg font-semibold leading-tight">{unit}</span>
        </p> : null}
        <h3 className={cn("rf-display font-bold tracking-tight", fact ? "mt-3 text-xl" : "text-[2.5rem] font-extrabold leading-none lg:text-7xl")}>{wine.name} {wine.vintage}</h3>
        <p className="mt-2 text-[15px] leading-snug text-(--rf-soft)">{persona === "discover" ? `${wine.grape}, ${wine.region}. ${usd.format(wine.price)}.` : reply.piece === "place" ? `${wine.grape}, ${wine.region}` : `Bin ${wine.bin}`}</p>
        {persona === "discover" ? <p className="mt-3 max-w-[34ch] text-[17px] leading-snug">{tasting(wine, currentYear)}</p> : null}
      </div>
      <motion.div layoutId={`bottle-${wine.id}`} initial={reduced ? false : { y: 50, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={reduced ? { duration: 0 } : SPRING}>
        <Bottle eager photo={photoFor(wine.colour, wine.id)} className={cn("w-auto max-w-none", reply.wines.length > 1 ? "lg:h-[42svh]" : "lg:h-[52svh]", reply.wines.length > 1 && move ? "h-[31svh]" : "h-[41svh]", "[@media(max-height:640px)]:h-[24svh]")} />
      </motion.div>

      <div className="col-span-2 grid gap-3 lg:col-span-1 lg:pb-1">
        {change ? <motion.div key="confirm" ref={asked} tabIndex={-1} role="group" aria-label={change.title} aria-describedby="ask-summary" initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="grid gap-3 outline-none!">
          <p id="ask-summary" className="rf-display flex min-h-12 items-center text-2xl font-bold tracking-tight">{change.summary}</p>
          <div className="grid grid-cols-2 gap-2">
            <RedButton tone="red" className="min-h-14 rounded-full text-[17px]" onClick={() => onConfirm(change)}>Confirm</RedButton>
            <RedButton tone="field" className="min-h-14 rounded-full bg-(--rf-white) text-[17px]" onClick={() => setChange(null)}>Cancel</RedButton>
          </div>
        </motion.div> : <>
          {reply.piece === "window" ? <Years wine={wine} currentYear={currentYear} year={year} onYear={setYear} /> : null}
          {sizes.length > 1 ? <fieldset className="flex gap-2"><legend className="sr-only">Pour size</legend>
            {sizes.map((size) => <label key={size} className="relative flex min-h-12 flex-1 cursor-pointer items-center justify-center rounded-full border border-(--rf-edge) bg-(--rf-white) text-[17px] font-semibold tabular-nums transition has-checked:bg-(--rf-ink) has-checked:text-(--rf-white) has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-(--rf-ink)">
              <input type="radio" name={`pour-${wine.id}`} checked={ml === size} onChange={() => setMl(size)} className="absolute inset-0 cursor-pointer opacity-0" />{size} ml
            </label>)}
          </fieldset> : null}
          {move?.action === "count" ? <div className="flex items-center gap-3">
            <button type="button" aria-label="One fewer" disabled={count === 0} onClick={() => setCount(count - 1)} className={ROUND}><Minus size={20} aria-hidden="true" /></button>
            <button type="button" aria-label="One more" disabled={count >= 9999} onClick={() => setCount(count + 1)} className={ROUND}><Plus size={20} aria-hidden="true" /></button>
            <span className="text-[15px] text-(--rf-soft)">Different on the shelf?</span>
            <span role="status" className="sr-only">{count === wine.bottles ? "" : bottles(count)}</span>
          </div> : null}
          {/* One place for the next move, always the same height, so the bottle never jumps. */}
          {reply.piece === "window" && year !== currentYear ? <RedButton className={NEXT} onClick={() => setYear(currentYear)}>Back to {currentYear}</RedButton>
            : move ? <RedButton ref={act} disabled={!ready} className={NEXT} onClick={() => ready && setChange(ready)}>{pouring ? `Pour ${ml} ml` : move.words}</RedButton>
            : persona === "discover" && onNext ? <RedButton className={NEXT} onClick={onNext}>Show another</RedButton>
            : reply.piece === "window" ? <div aria-hidden="true" className="min-h-14" /> : null}
        </>}
      </div>
    </article>
  );
}

function Years({ wine, currentYear, year, onYear }: { wine: TourWine; currentYear: number; year: number; onYear: (year: number) => void }) {
  const { start, end } = yearRange(wine, currentYear);
  const at = (value: number) => ((value - start) / (end - start)) * 100;
  return (
    <div>
      <div className="relative h-11">
        <div aria-hidden="true" className="absolute inset-x-0 top-[19px] h-1.5 overflow-hidden rounded-full border border-(--rf-edge)">
          <div className="absolute inset-y-0 bg-(--rf-ink)" style={{ left: `${at(wine.from)}%`, right: `${100 - at(wine.until)}%` }} />
        </div>
        <input type="range" min={start} max={end} step={1} value={year} onChange={(event) => onYear(Number(event.target.value))}
          aria-label={`Year for ${wine.name}`} aria-valuetext={`${year}. ${windowWords(wine, year).title}`} className="rf-years absolute inset-0 h-11 w-full rounded-full" />
      </div>
      <p aria-hidden="true" className="flex justify-between text-[15px] tabular-nums text-(--rf-soft)"><span>{start}</span><span>{end}</span></p>
    </div>
  );
}

function Rows({ reply, list, onWine }: PieceProps & { list: TourWine[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 5);
  return (
    <div className="mt-8">
      <ul className="divide-y divide-black/15">
        {shown.map((wine) => <li key={wine.id}>
          <button type="button" onClick={() => onWine(wine)} className="flex min-h-[72px] w-full items-center gap-4 text-left transition hover:bg-white/50">
            <motion.span layoutId={`bottle-${wine.id}`} className="block w-6 shrink-0"><Bottle photo={photoFor(wine.colour, wine.id)} className="mx-auto h-14 w-auto max-w-none" /></motion.span>
            <span className="min-w-0 flex-1 text-lg font-semibold leading-tight">{wine.name} {wine.vintage}<span className="block text-[15px] font-medium text-(--rf-soft)">Bin {wine.bin}</span></span>
            <span className="rf-display text-3xl font-bold tabular-nums tracking-tight">{reply.money ? usd.format(wine.bottles * wine.cost) : wine.bottles}</span>
          </button>
        </li>)}
      </ul>
      {list.length > shown.length ? <button type="button" onClick={() => setAll(true)} className="mt-2 min-h-12 text-[17px] font-semibold underline underline-offset-4">Show all {list.length}</button> : null}
    </div>
  );
}
