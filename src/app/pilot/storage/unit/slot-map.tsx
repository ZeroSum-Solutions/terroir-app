"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { slotName, type Address, type StorageRead } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { cn } from "@/lib/utils";
import { useSettledPress } from "../../safety/settled-press";
import { CARD, useLeaveGuard } from "../../setup/setup-api";
import { SlotGrid, type GridFocus, type Opening, type OpeningLook } from "../slot-grid";
import { addressOf, byWine, inOpening, isDeep, markOf, openingName, openingOf, reversed, roomIn, sameSlot, shortWords, wineWords, type InSlot, type Move } from "../slots";
import type { Refused } from "../storage-api";
import styles from "../storage.module.css";
import { count, placeWords, storageHref } from "../unit-words";
import type { Cellar, Command } from "../use-storage";
import { OpeningSheet } from "./opening-sheet";
import { PhotoWithSlots } from "./photo-stage";
import { Trouble } from "./trouble";

type Opened = StorageRead<"unit">;
/** What to say when a change is saved, and the moves that would undo it. They name slots of the rows as they were at `version`. */
export type Step = { version: number; moves: Move[]; words: string; undo: boolean };
/** A closing sheet keeps the page behind it silent for a moment, and a screen reader would miss what appears there then. */
const QUIET_MS = 60;

/**
 * The words stick to the top of the screen, and any place or wine can make them long. So their height is measured, and the opening with
 * the focus stays in view when they come to lie on it, or push it down, but not while the person is `away` from the slots.
 */
function useClear(away: boolean) {
  const section = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const isAway = useEffectEvent(() => away);
  useLayoutEffect(() => {
    if (!bar.current || typeof ResizeObserver === "undefined") return;
    let height = bar.current.offsetHeight;
    const watch = new ResizeObserver(() => {
      const [around, words, focused] = [section.current, bar.current, document.activeElement];
      if (!around || !words) return;
      const grown = words.offsetHeight - height;
      height = words.offsetHeight;
      around.style.setProperty("--under", `${height}px`);
      if (isAway() || !focused?.matches("[data-opening]") || !around.contains(focused)) return;
      const [over, under] = [words.getBoundingClientRect(), focused.getBoundingClientRect()];
      // Only one that was on the screen before. A person who has scrolled away from it stays where they are.
      if (under.bottom > over.top && under.top - grown < window.innerHeight) focused.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    watch.observe(bar.current);
    return () => watch.disconnect();
  }, []);
  return { section, bar };
}

/**
 * The slots of a unit with their bottles. A press on an opening shows what is in it, and the way to put a bottle there, move it or take
 * it out. `command` belongs to the page, so that nothing else can start while a change is on its way. While what was read is `stale`
 * nothing can be changed, because it can show something else than what is saved.
 */
export function SlotMap({ cellar, opened, command, last, setLast, stale, refused, wanted, onSeen, reload }: {
  cellar: Cellar; opened: Opened; command: Command; stale: boolean; refused: Refused | null;
  /** The change that was sent last. It belongs to the command, which can wait for an answer while the slots are off the page. */ last: Step | null; setLast: (step: Step) => void;
  /** The bottle that the person looked for, until they press a slot. */ wanted: string | null; onSeen: () => void; reload: () => void;
}) {
  const { unit, bottles } = opened;
  const { send, resend, busy, problem, unsure, clear } = command;
  const [open, setOpen] = useState<{ at: Opening; version: number } | null>(null);
  const [mover, setMover] = useState<{ bottleId: string; words: string } | null>(null);
  /** The change that the words above the slots are about. */
  const [said, setSaid] = useState<Step | null>(null);
  const [focus, setFocus] = useState<GridFocus | null>(null);
  const [quiet, setQuiet] = useState(false);
  /** The person works on the photo, with a finger or a mouse. The focus still goes to the slots, but the page doesn't leave the photo for them. It ends with a key, a press in the grid, or when the photo leaves the screen. */
  const [pressedThere, setOnPhoto] = useState(false);
  const onPhoto = pressedThere && Boolean(unit.photo?.corners);
  const { section, bar } = useClear(onPhoto);
  const gone = useRef<HTMLParagraphElement>(null);
  /** Other rows can have come from another phone. Then an opening that was pressed before is another one now, or none. */
  const at = open?.version === unit.unitVersion ? open.at : null;
  const lost = open && !at ? `${open.at.row}/${open.at.column}` : null;
  const find = (bottleId: string | null | undefined) => bottles.find(({ bottle }) => bottle.bottleId === bottleId) ?? null;
  const [found, moving] = [find(wanted), find(mover?.bottleId)];
  const waiting = busy || problem !== null || stale;
  useLeaveGuard(busy);
  // The slots can come under a finger that pressed Cancel twice. A sheet that closes has a guard of its own.
  const settled = useSettledPress(null);
  // The sheet that had the focus was closed by the page. The opening can be gone too, and then it is the one that the Tab key goes to.
  const giveFocus = useEffectEvent((opening: string) => {
    (section.current?.querySelector<HTMLElement>(`[data-opening="${opening}"]`) ?? section.current?.querySelector<HTMLElement>('[data-opening][tabindex="0"]'))?.focus({ preventScroll: onPhoto });
  });
  useEffect(() => { if (lost) giveFocus(lost); }, [lost]);
  useEffect(() => {
    if (at) return;
    const timer = setTimeout(() => setQuiet(false), QUIET_MS);
    return () => clearTimeout(timer);
  }, [at]);
  /** Where the bottle is that the person looked for. When it has no slot here, it is the bottle itself. */
  const sought = found ? `${found.row}/${found.column}` : wanted;
  const shown = useRef<string | null>(null);
  // Its slot comes to the middle of the screen with the focus, or the words that say that it isn't here. It happens once for each slot it
  // is in, after an account check that hides the page, and not to a person who is busy beside the slots. The page around them, which has the
  // focus after "Try again" or a tap on nothing, isn't beside them.
  useEffect(() => {
    const around = section.current;
    if (sought === null || sought === shown.current || !around || around.closest("[hidden]")) return;
    shown.current = sought;
    if (!document.activeElement?.contains(around) && !around.contains(document.activeElement)) return;
    const target = around.querySelector<HTMLElement>("[data-lit]") ?? gone.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center", inline: "center" });
  }, [sought, cellar.check, section]);
  // An answer can come while the page is held for an account check, and what is hidden takes no focus.
  const kept = useRef<Opening | null>(null);
  useEffect(() => { kept.current = last && openingOf(last.moves); }, [last]);
  useEffect(() => {
    if (kept.current && document.activeElement === document.body) section.current?.querySelector<HTMLElement>(`[data-opening="${kept.current.row}/${kept.current.column}"]`)?.focus({ preventScroll: true });
  }, [cellar.check, section]);

  /** Without an opening it is the first one, or the one that had the focus last. */
  const focusOn = (to: Opening | null) => setFocus((before) => ({ at: { row: to?.row ?? 0, column: to?.column ?? 0 }, turn: (before?.turn ?? 0) + 1 }));
  /** Nothing of a change is under way any more. */
  const settle = () => { setOpen(null); setMover(null); };
  async function carryOut(step: Step, sending: ReturnType<Command["send"]>) {
    setLast(step);
    setSaid(null);
    if (!await sending) return;
    setSaid(step);
    settle();
    focusOn(openingOf(step.moves));
    reload();
  }
  const arrange = (step: Step) => { void carryOut(step, send({ kind: "arrange", unitId: unit.unitId, expectedVersion: step.version, moves: step.moves })); };
  const change = (moves: Move[], words: string) => arrange({ version: unit.unitVersion, moves, words, undo: true });
  /** After an answer that saved nothing, or that never came, the page shows what is saved now. */
  function look() {
    focusOn(at ?? moving ?? (last && openingOf(last.moves)));
    clear();
    settle();
    setSaid(null);
    reload();
  }

  /** Two bottles change places when there is one in that slot already. */
  function put(bottle: InSlot, to: Address) {
    const move = (one: InSlot, target: Address): Move => ({ bottleId: one.bottle.bottleId, from: { unitId: unit.unitId, ...addressOf(one) }, to: target });
    const other = to.place === null ? undefined : inOpening(bottles, to).find(({ place }) => place === to.place);
    const words = shortWords(bottle);
    if (!other) return change([move(bottle, to)], `${words} is now in ${slotName(unit.rows, to)}.`);
    // Cut short, two wines of one producer can read the same.
    const [one, two] = shortWords(other) === words ? [wineWords(bottle.bottle), wineWords(other.bottle)] : [words, shortWords(other)];
    change([move(bottle, to), move(other, addressOf(bottle))], `${one} and ${two} changed places.`);
  }
  function press(to: Opening, seenOnPhoto = false) {
    setOnPhoto(seenOnPhoto);
    onSeen();
    const row = unit.rows[to.row - 1];
    if (!moving || isDeep(row)) {
      if (!moving) setMover(null);
      setSaid(null);
      setQuiet(true);
      return setOpen({ at: to, version: unit.unitVersion });
    }
    if (moving.row === to.row && moving.column === to.column) return stop();
    if (!row.pile) return put(moving, { ...to, place: 1 });
    if (roomIn(unit.rows, bottles, to).length > 0) return put(moving, { ...to, place: null });
    setSaid({ version: unit.unitVersion, moves: [], undo: false, words: `${openingName(to)} is full. Choose another one, or take a bottle out of it first.` });
  }
  function stop() {
    focusOn(moving);
    settle();
    setSaid(null);
  }
  function show(to: Opening): OpeningLook {
    const { holds } = unit.rows[to.row - 1];
    const here = inOpening(bottles, to);
    const wines = byWine(here).map(({ words }) => words);
    const names = `${wines.slice(0, 3).join("; ")}${wines.length > 3 ? `; and ${count(wines.length - 3, "other wine", "other wines")}` : ""}`;
    const inside = here.length === 0 ? "empty" : holds === 1 ? names : `${here.length} of ${holds} bottles. ${names}`;
    const marked = moving ?? found;
    const lit = marked !== null && marked.row === to.row && marked.column === to.column;
    const about = !lit ? "" : moving ? ". The bottle you are moving is here" : ". The bottle you looked for is here";
    return { words: `${openingName(to)}: ${inside}${about}`, text: markOf(unit.rows[to.row - 1], here.length), lit, look: here.length === 0 ? "empty" : here.length < holds ? "part" : "full" };
  }

  const trouble = problem ? <Trouble problem={problem} onAgain={unsure ? () => { if (last) void carryOut(last, resend()); } : null} onLook={look} /> : null;
  /** Whether the slots still show what a change did. Another phone can have changed them since, also before an answer that came late. */
  const stands = ({ version, moves }: Step) => version === unit.unitVersion && moves.every(({ bottleId, to }) => { const now = find(bottleId); return to && now ? sameSlot(now, to) : !to && !now; });
  /** The one thing to say above the slots, with what can be done about it. `more` is said after it, and goes again. */
  function notice(): { words: string; more?: string; button?: ReactNode; strong?: boolean } | null {
    if (busy) return { words: "Saving…" };
    if (problem) return null;
    if (stale && refused) {
      const again = <PressButton size="sm" onClick={() => { focusOn(last && openingOf(last.moves)); reload(); }}>Try again</PressButton>;
      return { words: `${said ? `${said.words} But we` : "We"} couldn’t load the slots again. Check the connection.`, button: again };
    }
    if (mover && !moving) return { words: `${mover.words} has no slot here any more, so there is nothing to move.` };
    if (moving) return { words: said && stands(said) ? said.words : `Moving ${mover!.words}. Press where it goes.`, strong: true, button: <PressButton size="sm" onClick={stop}>Don’t move it</PressButton> };
    if (open && !at) return { words: "The rows were changed meanwhile, so that slot was closed. Press it again." };
    if (!said) return stale ? { words: "Loading what is saved…" } : null;
    if (!stale && !stands(said)) return { words: "That was saved, and the slots were changed again after it. This is how they are now." };
    const undo = <PressButton size="sm" disabled={stale} onClick={() => arrange({ version: said.version, moves: reversed(said.moves, unit.unitId), words: "It is as it was before.", undo: false })}>Undo</PressButton>;
    return { words: said.words, more: stale ? "Loading the slots…" : undefined, button: said.undo ? undo : null };
  }
  const now = at || quiet ? null : notice();
  /** A margin at the top would show below the bar while that has no height. */
  const gap = onPhoto ? "" : "mt-md";
  const single = unit.rows.filter(({ holds }) => holds === 1).length;
  const help = <p className="text-control text-ink-soft">Press a slot to see what is in it, or to put a bottle there. Row 1 is at the top, and column 1 on the left.</p>;
  /** With the keyboard it is the slot with the focus that has to be seen. What is typed in a sheet, or closes it, leaves the photo where it is. */
  function onKeys({ target }: KeyboardEvent) {
    if (!(target as Element).closest("dialog")) setOnPhoto(false);
  }

  return (
    <section ref={section} className={`${CARD} min-w-0`} aria-labelledby="slots-title" onClickCapture={settled} onKeyDownCapture={onKeys}>
      <h2 id="slots-title" className="font-serif text-subheading">Slots</h2>
      <div ref={bar} className={cn(styles.bar, onPhoto && styles.over)}>
        {/* Always there, so that a screen reader hears the words arrive, and only the new ones. */}
        <div role="status" aria-atomic="false">
          {now ? (
            <div className={`${gap} flex flex-wrap items-center justify-between gap-x-sm gap-y-xs rounded-md p-sm text-control ${now.strong ? "bg-surface-inverse text-on-inverse" : "border border-rule bg-surface-raised"}`}>
              <div className="min-w-0 flex-1 basis-48 wrap-anywhere"><p tabIndex={-1} data-why="" className="outline-none">{now.words}</p>{now.more ? <p>{now.more}</p> : null}</div>
              {now.button}
            </div>
          ) : null}
        </div>
        {at || !trouble ? null : <div className={gap}>{trouble}</div>}
      </div>
      <div className="mt-md grid gap-md">
        {/* One of these stands here, so the slots move as little as they can. */}
        {onPhoto ? help : moving ? (single === 0 ? null : <p className="text-control text-ink-soft">{single < unit.rows.length ? "In a slot for one bottle, two bottles change places." : "If there is a bottle already, the two change places."}</p>)
          : now && !(stale && !said) ? null : found ? <p className="text-control font-medium wrap-anywhere">{wineWords(found.bottle)} is in {slotName(unit.rows, found)}. That slot is lit.</p> : wanted ? (
            <p ref={gone} tabIndex={-1} className="text-control font-medium outline-none">The bottle you looked for isn’t in here any more. <Link href={storageHref(cellar.tenantId)} onClick={guarded(storageHref(cellar.tenantId))} className="underline focus-ring">Look for it again</Link></p>
          ) : help}
        <SlotGrid
          label={`Slots of ${unit.name}`} rows={unit.rows} show={show} onPress={press} waiting={waiting}
          focus={focus} still={onPhoto}
        />
        {unit.photo ? <PhotoWithSlots opened={opened} photo={unit.photo} lit={moving ?? found} onPress={(to) => { if (!waiting) press(to, true); }} onGone={() => setOnPhoto(false)} /> : null}
      </div>
      {at ? (
        <OpeningSheet
          cellar={cellar} opened={opened} at={at} moving={moving} busy={busy} trouble={trouble} arrange={change} place={placeWords(unit.place.path)}
          onMove={(bottle) => { focusOn(at); setOpen(null); setMover({ bottleId: bottle.bottle.bottleId, words: shortWords(bottle) }); }}
          onPut={(to) => { if (moving) put(moving, to); }} onClose={() => { if (problem) return look(); focusOn(at); setOpen(null); }}
        />
      ) : null}
    </section>
  );
}
