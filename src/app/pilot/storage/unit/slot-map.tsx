"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { slotCount, slotName, type Address, type StorageRead } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { cn } from "@/lib/utils";
import { useSettledPress } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import { OFF } from "../cellar-only";
import { SlotGrid, type GridFocus, type Opening, type OpeningLook } from "../slot-grid";
import { addressOf, byWine, inOpening, isDeep, markOf, openingName, openingOf, reversed, roomIn, sameSlot, shortWords, wineWords, type InSlot, type Move } from "../slots";
import type { Refused } from "../storage-api";
import styles from "../storage.module.css";
import { count, placeWords, storageHref } from "../unit-words";
import type { Cellar, Command } from "../use-storage";
import { OpeningSheet } from "./opening-sheet";
import { SuggestSheet } from "./suggest-sheet";
import { Trouble } from "./trouble";
import { UnitPicture } from "../twin/unit-picture";

type Opened = StorageRead<"unit">;
/** What to say when a change is saved, and the moves that would undo it. They name slots of the rows as they were at `version`. */
export type Step = { version: number; moves: Move[]; words: string; undo: boolean; /** It was sent again, so other changes can have come after it. */ again?: boolean; /** Nothing was changed, because this pile is full. */ full?: Opening; /** The slots were seen to be otherwise since. Then it stays past, also when they are the same again. */ past?: boolean };
/** The keys that go to a slot or press it. Others, such as Alt before Tab or a key for a screenshot, leave the page as it is. */
const SLOT_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Tab", "Enter", " "]);
/** A closing sheet keeps the page behind it silent for a moment, and a screen reader would miss what appears there then. */
const QUIET_MS = 60;
const photoTop = (section: HTMLElement | null) => section?.querySelector("img")?.getBoundingClientRect().top ?? 0;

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
 * nothing can be changed, because it can show something else than what is saved. The same goes for an open sheet while it is `old`.
 */
export function SlotMap({ cellar, opened, command, last, setLast, stale, old, refused, wanted, onSeen, reload }: {
  cellar: Cellar; opened: Opened; command: Command; stale: boolean; old: boolean; refused: Refused | null;
  /** The change that was sent last. It belongs to the command, which can wait for an answer while the slots are off the page. */ last: Step | null; setLast: (step: Step) => void;
  /** The bottle that the person looked for, until they press a slot. */ wanted: string | null; onSeen: () => void; reload: () => void;
}) {
  const { unit, bottles } = opened;
  const { send, resend, busy, problem, unsure, clear } = command;
  const [open, setOpen] = useState<{ at: Opening; version: number } | null>(null);
  /** The sheet with a place for every bottle is open. */
  const [suggesting, setSuggesting] = useState(false);
  const [mover, setMover] = useState<{ bottleId: string; words: string; from: Address; version: number; /** It was somewhere else since. Then it stays where it is, also when it comes back. */ off?: "moved" | "gone" } | null>(null);
  /** The change that the words above the slots are about. */
  const [said, setSaid] = useState<Step | null>(null);
  const [focus, setFocus] = useState<GridFocus | null>(null);
  const [quiet, setQuiet] = useState(false);
  /** The person works on the photo, with a finger or a mouse. The focus still goes to the slots, but the page doesn't leave the photo for them. It ends with a key that goes to a slot, a press in the grid, or when the photo leaves the screen. */
  const [pressedThere, setOnPhoto] = useState(false);
  const onPhoto = pressedThere && Boolean(unit.photo?.corners);
  const { section, bar } = useClear(onPhoto);
  /** Where the photo was on the screen when this began or ended. What stands above the slots can get another height then, and not every browser makes up for it. */
  const stood = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (stood.current === null) return;
    const by = photoTop(section.current) - stood.current;
    stood.current = null;
    if (Math.abs(by) > 0.5) window.scrollBy({ top: by, behavior: "instant" });
  });
  function goOn(there: boolean) {
    if (onPhoto || there) stood.current = photoTop(section.current);
    setOnPhoto(there);
  }
  const gone = useRef<HTMLParagraphElement>(null);
  /** Other rows can have come from another phone. Then an opening that was pressed before is another one now, or none. */
  const at = open?.version === unit.unitVersion ? open.at : null;
  const lost = open && !at ? `${open.at.row}/${open.at.column}` : null;
  const find = (bottleId: string | null | undefined) => bottles.find(({ bottle }) => bottle.bottleId === bottleId) ?? null;
  /** Slots that are being read again, or couldn’t be, can show where the bottle was. So nothing is lit then. */
  const sure = !stale && !old && refused === null;
  const [sought, found] = [sure ? find(wanted) : null, find(mover?.bottleId)];
  /** Only from where the person saw it. When it went to another slot meanwhile, two bottles could change places that they never meant. */
  const moving = found && mover && mover.version === unit.unitVersion && sameSlot(found, mover.from) && !mover.off ? found : null;
  const off = found ? "moved" : "gone";
  if (mover && !moving && mover.off !== off) setMover({ ...mover, off });
  /** Whether the slots still show what a change did. Another phone can have changed them since, also before an answer that came late. */
  const stands = ({ version, moves, full, past }: Step) => !past && version === unit.unitVersion && (!full || roomIn(unit.rows, bottles, full).length === 0)
    && moves.every(({ bottleId, to }) => { const now = find(bottleId); return to && now ? sameSlot(now, to) : !to && !now; });
  if (said && !stale && !said.past && !stands(said)) setSaid({ ...said, past: true });
  const waiting = busy || problem !== null || stale;
  // The slots can come under a finger that pressed Cancel twice. A sheet that closes has a guard of its own.
  const settled = useSettledPress(null);
  // The sheet that had the focus was closed by the page. The opening can be gone too, and then it is the one that the Tab key goes to.
  const giveFocus = useEffectEvent((opening: string) => {
    (section.current?.querySelector<HTMLElement>(`[data-opening="${opening}"]`) ?? section.current?.querySelector<HTMLElement>('[data-opening][tabindex="0"]'))?.focus({ preventScroll: onPhoto });
  });
  useEffect(() => { if (lost) giveFocus(lost); }, [lost]);
  useEffect(() => {
    if (at || suggesting) return;
    const timer = setTimeout(() => setQuiet(false), QUIET_MS);
    return () => clearTimeout(timer);
  }, [at, suggesting]);
  /** Where the bottle is that the person looked for. When it has no slot here, it is the bottle itself. */
  const aim = !sure ? null : sought ? `${sought.row}/${sought.column}` : wanted;
  const shown = useRef<string | null>(null);
  // Its slot comes to the middle of the screen with the focus, or the words that say that it isn't here. It happens on arrival, after an
  // account check that hides the page, and not to a person who is busy beside the slots. The page around them, which has the focus after
  // "Try again" or a tap on nothing, isn't beside them. When the bottle goes to another slot later, the focus follows only from the last one.
  useEffect(() => {
    const around = section.current;
    if (aim === null || aim === shown.current || !around || around.closest("[hidden]")) return;
    const [before, at] = [shown.current, document.activeElement];
    shown.current = aim;
    if (before === null ? !at?.contains(around) && !around.contains(at) : at !== gone.current && at?.getAttribute("data-opening") !== before) return;
    const target = around.querySelector<HTMLElement>("[data-lit]") ?? gone.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center", inline: "center" });
  }, [aim, cellar.check, section]);
  // An answer can come while the page is held for an account check, and what is hidden takes no focus.
  const kept = useRef<Opening | null>(null);
  useEffect(() => { kept.current = last && openingOf(last.moves); }, [last]);
  useEffect(() => {
    if (kept.current && document.activeElement === document.body) section.current?.querySelector<HTMLElement>(`[data-opening="${kept.current.row}/${kept.current.column}"]`)?.focus({ preventScroll: true });
  }, [cellar.check, section]);

  /** What had the focus above the slots can go with its words, when other ones come from another phone. */
  const above = useRef<Element | null>(null);
  useEffect(() => {
    if (!above.current || above.current.isConnected) return;
    above.current = null;
    if (document.activeElement === document.body) (bar.current?.querySelector<HTMLElement>("[data-why]") ?? section.current?.querySelector<HTMLElement>('[data-opening][tabindex="0"]'))?.focus({ preventScroll: true });
  });

  /** The button that opened the suggestion can be gone when its sheet closes, because another phone gave the last bottle a slot. */
  const asked = useRef(false);
  useEffect(() => {
    if (!suggesting && asked.current && document.activeElement === document.body) {
      (section.current?.querySelector<HTMLElement>("[data-suggest]") ?? section.current?.querySelector<HTMLElement>('[data-opening][tabindex="0"]'))?.focus({ preventScroll: true });
    }
    asked.current = suggesting;
  }, [suggesting, section]);

  /** The link in the words about the bottle goes while the slots are read again. */
  const link = useRef<Element | null>(null);
  useEffect(() => {
    if (!link.current || link.current.isConnected) return;
    link.current = null;
    if (document.activeElement === document.body) gone.current?.focus({ preventScroll: true });
  });

  /** A press while nothing can be changed goes to the reason, when there is one that the person has to answer. A change that is unclear comes before slots that can’t be loaded. */
  const showWhy = () => { if (problem || refused) bar.current?.querySelector<HTMLElement>(problem ? '[role="alert"][data-why]' : "[data-why]")?.focus(); };
  /** Without an opening it is the first one, or the one that had the focus last. */
  const focusOn = (to: Opening | null) => setFocus((before) => ({ at: { row: to?.row ?? 0, column: to?.column ?? 0 }, turn: (before?.turn ?? 0) + 1 }));
  /** Nothing of a change is under way any more. */
  const settle = () => { setOpen(null); setMover(null); setSuggesting(false); };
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
  /** After an answer that saved nothing, or that never came, the page shows what is saved now. One that never came can still be carried out, so it stays until the same is sent again. */
  function look() {
    focusOn(at ?? moving ?? (last && openingOf(last.moves)));
    if (!unsure) clear();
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
    // Cut short, two wines of one producer can read the same. In full they could be higher than the screen.
    change([move(bottle, to), move(other, addressOf(bottle))], shortWords(other) === words ? "The two bottles changed places." : `${words} is now in ${slotName(unit.rows, to)}, and ${shortWords(other)} in ${slotName(unit.rows, addressOf(bottle))}.`);
  }
  function press(to: Opening, seenOnPhoto = false) {
    goOn(seenOnPhoto);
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
    setSaid({ version: unit.unitVersion, moves: [], undo: false, full: to, words: `${openingName(to)} is full. Choose another one, or take a bottle out of it first.` });
  }
  /** What was said last comes back when the sheet closes without a change, with its Undo. */
  function suggest() {
    onSeen();
    setMover(null);
    setQuiet(true);
    setSuggesting(true);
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
    const marked = moving ?? sought;
    const lit = marked !== null && marked.row === to.row && marked.column === to.column;
    const about = !lit ? "" : moving ? ". The bottle you are moving is here" : ". The bottle you looked for is here";
    return { words: `${openingName(to)}: ${inside}${about}`, text: markOf(unit.rows[to.row - 1], here.length), lit, look: here.length === 0 ? "empty" : here.length < holds ? "part" : "full" };
  }

  const trouble = problem ? <Trouble problem={problem} check={cellar.check} onAgain={unsure ? () => { if (last) void carryOut({ ...last, again: true }, resend()); } : null} onLook={look} /> : null;
  /** The one thing to say above the slots, with what can be done about it. `more` is said after it, and goes again. */
  const saidWords = said?.again && stale ? "Your change was saved." : said?.words;
  function notice(): { words: string; more?: string; button?: ReactNode; strong?: boolean } | null {
    if (busy) return { words: "Saving…" };
    if (stale && refused) {
      const again = <PressButton size="sm" onClick={() => { focusOn(last && openingOf(last.moves)); reload(); }}>Try again</PressButton>;
      return { words: `${said ? `${saidWords} But we` : "We"} couldn’t load the slots again. Check the connection.`, button: again };
    }
    if (problem) return null;
    if (mover && !moving) return { words: found ? `${mover.words} or its rows were changed meanwhile, so it isn’t being moved. Press its slot to start again.` : `${mover.words} has no slot here any more, so there is nothing to move.` };
    if (moving) return { words: said && stands(said) ? said.words : `Moving ${mover!.words}. Press where it goes.`, strong: true, button: <PressButton size="sm" onClick={stop}>Don’t move it</PressButton> };
    if (open && !at) return { words: "The rows were changed meanwhile, so that slot was closed. Press it again." };
    if (!said) return stale ? { words: "Loading what is saved…" } : null;
    if (!stale && !stands(said)) return { words: "That was saved, and the slots were changed again after it. This is how they are now." };
    const undo = <PressButton size="sm" disabled={stale} onClick={() => arrange({ version: said.version, moves: reversed(said.moves, unit.unitId), words: "It is as it was before.", undo: false })}>Undo</PressButton>;
    return { words: saidWords!, more: stale ? "Loading the slots…" : undefined, button: said.undo ? undo : null };
  }
  const now = at || suggesting || quiet ? null : notice();
  /** A margin at the top would show below the bar while that has no height. */
  const gap = onPhoto ? "" : "mt-md";
  const single = unit.rows.filter(({ holds }) => holds === 1).length;
  const help = <p className="text-control text-ink-soft">Press a slot to see what is in it, or to put a bottle there. Row 1 is at the top, and column 1 on the left.</p>;
  /** With the keyboard it is the slot with the focus that has to be seen. What is typed in a sheet, or closes it, leaves the photo where it is. */
  function onKeys({ target, key, altKey, ctrlKey, metaKey }: KeyboardEvent) {
    if (SLOT_KEYS.has(key) && !altKey && !ctrlKey && !metaKey && !(target as Element).closest("dialog")) setOnPhoto(false);
  }

  return (
    <section ref={section} className={`${CARD} min-w-0`} aria-labelledby="slots-title" onClickCapture={settled} onKeyDownCapture={onKeys}>
      <h2 id="slots-title" className="font-serif text-subheading">Slots</h2>
      <div ref={bar} className={cn(styles.bar, onPhoto && styles.over)} onFocus={({ target }) => { above.current = target; }} onBlur={({ relatedTarget }) => { if (relatedTarget) above.current = null; }}>
        {/* Always there, so that a screen reader hears the words arrive, and only the new ones. */}
        <div role="status" aria-atomic="false">
          {now ? (
            <div className={`${gap} flex flex-wrap items-center justify-between gap-x-sm gap-y-xs text-control ${now.strong ? "rounded-md bg-surface-inverse p-sm text-on-inverse" : "border-b border-rule bg-surface py-sm"}`}>
              <div className="min-w-0 flex-1 basis-48 wrap-anywhere"><p tabIndex={-1} data-why="" className="outline-none">{now.words}</p>{now.more ? <p>{now.more}</p> : null}</div>
              {now.button}
            </div>
          ) : null}
        </div>
        {at || suggesting || !trouble ? null : <div className={gap}>{trouble}</div>}
      </div>
      <div className="mt-md grid gap-md">
        {/* One of these stands here, so the slots move as little as they can. */}
        {onPhoto ? help : moving ? (single === 0 ? null : <p className="text-control text-ink-soft">{single < unit.rows.length ? "In a slot for one bottle, two bottles change places." : "If there is a bottle already, the two change places."}</p>)
          : now && !(stale && !said) ? null : wanted ? (
            <p ref={gone} tabIndex={-1} className="text-control font-medium wrap-anywhere outline-none"
              onFocus={({ target }) => { link.current = target; }} onBlur={({ relatedTarget }) => { if (relatedTarget) link.current = null; }}>
              {!sure ? "Where the bottle is now shows once the slots are loaded again."
                : sought ? `${wineWords(sought.bottle)} is in ${slotName(unit.rows, sought)}. That slot is lit. Press it to move the bottle or take it out.` : (
                  <>The bottle you looked for has no slot here. <Link href={storageHref(cellar.tenantId)} onClick={guarded(storageHref(cellar.tenantId))} className="flex min-h-11 w-fit items-center underline focus-ring">Look for it again</Link></>
                )}
            </p>
          ) : help}
        <SlotGrid
          label={`Slots of ${unit.name}`} rows={unit.rows} show={show} onPress={press} waiting={waiting}
          onWaiting={showWhy} focus={focus} still={onPhoto}
        />
        {/* Before the button, which comes and goes. Its room stays for somebody on the photo, because a page that gets shorter at its end moves. */}
        {unit.photo ? <UnitPicture accountId={cellar.accountId} tenantId={cellar.tenantId} opened={opened} photo={unit.photo} lit={moving ?? sought} stale={stale} old={old} onPress={(to) => { if (waiting) showWhy(); else press(to, true); }} onPressTwin={(to) => { if (waiting) showWhy(); else press(to, false); }} onGone={() => flushSync(() => goOn(false))} /> : null}
        {opened.loose > 0 && slotCount(unit.rows) > bottles.length && !moving ? (
          <div><PressButton data-suggest="" aria-disabled={waiting || undefined} className={OFF} onClick={() => { if (waiting) showWhy(); else suggest(); }}>Suggest places</PressButton></div>
        ) : onPhoto ? <div key="room" className="invisible"><PressButton tabIndex={-1}>Suggest places</PressButton></div> : null}
      </div>
      {at ? (
        <OpeningSheet
          cellar={cellar} opened={opened} at={at} moving={moving} place={placeWords(unit.place.path)} busy={busy} old={stale || old} failed={refused !== null} trouble={trouble} arrange={change} onReload={reload}
          onMove={(bottle) => { focusOn(at); setOpen(null); setMover({ bottleId: bottle.bottle.bottleId, words: shortWords(bottle), from: addressOf(bottle), version: unit.unitVersion }); }}
          onPut={(to) => { if (moving) put(moving, to); }} onClose={() => { if (problem) return look(); focusOn(at); setOpen(null); }}
        />
      ) : null}
      {suggesting ? (
        <SuggestSheet
          cellar={cellar} opened={opened} place={placeWords(unit.place.path)} busy={busy} old={stale || old} failed={refused !== null} trouble={trouble} arrange={change} onReload={reload}
          onClose={() => { if (problem) look(); else setSuggesting(false); }}
        />
      ) : null}
    </section>
  );
}
