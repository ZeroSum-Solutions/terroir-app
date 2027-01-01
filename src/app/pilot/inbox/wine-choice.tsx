"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FIND_TEXT_MAX, findTextSchema, vintageWords, wineWords, type FoundWine, type Vintage, type WinesRead } from "@/domains/pilot/wines/port";

import { SafetySheet } from "../safety/safety-sheet";
import { useSettledPress } from "../safety/settled-press";
import { INPUT, type Refused } from "../setup/setup-api";
import { ADD_ADDRESS } from "../wines/find-address";
import { keyOf, useFound } from "../wines/use-found";
import { readWine } from "../wines/wines-api";
import type { ChosenWine } from "./chat/outbox";
import { guardedFromSheet } from "./from-sheet";
import inbox from "./inbox.module.css";
import { useSecondTapHeld } from "./second-tap-held";
import { About, Failed, SOFT, TEXT_LINK, type EntryWine, type PageWine } from "./wine-choice-parts";
import { EntryPanel } from "./wine-entry";
import styles from "./wine-choice.module.css";

export type { ChosenWine };

type Choose = (wine: ChosenWine) => void;
/** What the sheet says of the place that the wine goes to. */
export type WineChoiceWords = {
  /** The name of the list of wines that can go there. */ list: string;
  /** What comes after adding a wine that no list has, on a page of its own, as a sentence. */ then: string;
  /** What the page below loses when a link in the sheet leaves it, in sentences. Left out when it loses nothing. */ leaving?: string;
};

/**
 * Finds a wine, and then its vintage. Only a wine that has a page can be chosen, because whoever reads of it opens it there. One
 * that only a catalog lists gets its page here first. A page that shows this takes it away when somebody else signs in.
 */
export function WineChoice({ words, opener, onChoose, onClose }: {
  words: WineChoiceWords; /** The button that it came from, which gets the focus back. */ opener: RefObject<HTMLButtonElement | null>;
  /** The page takes the sheet away at once after either, in the same call: another choice can come from one that stays. */ onChoose: Choose; onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  /** Each search starts a new list, also one for the same words. */
  const [search, setSearch] = useState<{ text: string; typed: string; round: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<PageWine | EntryWine | null>(null);
  /** The vintage that a catalog's wine was to have, when a page is chosen in its place. */
  const [wanted, setWanted] = useState<Vintage | null>(null);
  const pick = (wine: PageWine | EntryWine | null, vintage: Vintage | null = null) => { setPicked(wine); setWanted(vintage); };
  /** A page is being added. */
  const [isBusy, setIsBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  /** Each time that what was found goes, for a search or to look again, or that what is under the finger moves. A second tap would hit something else, or what is beside the sheet. */
  const [turns, setTurns] = useState(0);
  const turn = () => setTurns((count) => count + 1);
  /** The person went to the field after the last search began. */
  const cameBack = useRef(false);
  /** The row of the wine that was picked. */
  const from = useRef<string | null>(null);
  const id = useId();
  useSecondTapHeld();
  // The list is as it was, and the person goes on at the wine that they came from. After the sheet, which goes to its title.
  useEffect(() => { if (picked === null && from.current !== null) panel.current?.querySelector<HTMLElement>(`[data-wine="${from.current}"]`)?.focus(); }, [picked]);

  function find(event: FormEvent) {
    event.preventDefault();
    const text = findTextSchema.safeParse(typed);
    setProblem(text.success ? null : typed.trim() === "" ? "Type a producer or a wine first." : "These words can’t be read. Type them again.");
    if (!text.success) return field.current?.focus();
    cameBack.current = false;
    turn();
    setSearch({ text: text.data, typed, round: (search?.round ?? 0) + 1 });
  }
  /** Somebody who types on while the wines are on their way, or has come back to the field for that, stays in it. */
  const isTyping = () => document.activeElement === field.current && (cameBack.current || typed !== search?.typed);
  return (
    <SafetySheet title={picked === null ? "Choose a wine" : `${picked.from === "page" ? "Which vintage of" : "Add"} ${wineWords({ ...picked, vintage: null })}?`} opener={opener} notice={String(turns)} busy={isBusy} onClose={onClose}>
      <form ref={panel} role="search" noValidate aria-label="Wines" hidden={picked !== null} className="grid gap-sm" onSubmit={find}>
        <div>
          <label htmlFor={`${id}-text`} className="text-control">Producer, wine or year</label>
          <input ref={field} id={`${id}-text`} type="text" value={typed} maxLength={FIND_TEXT_MAX} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" className={INPUT}
            aria-invalid={problem !== null || undefined} aria-describedby={problem !== null ? `${id}-problem` : undefined} onFocus={() => { cameBack.current = true; }} onChange={(event) => { setTyped(event.target.value); setProblem(null); }} />
          {problem !== null ? <p id={`${id}-problem`} role="alert" className={`${inbox.problem} mt-xs text-control`}>{problem}</p> : null}
        </div>
        <div className={styles.actions}><PressButton type="submit">Find wines</PressButton><PressButton onClick={onClose}>Close</PressButton></div>
        {search ? <Found key={search.round} text={search.text} words={words} onLeave={onClose} isTyping={isTyping} onRetry={turn} onPick={(wine) => { from.current = keyOf(wine); pick(wine); }} /> : null}
      </form>
      {picked?.from === "page" ? <Vintages key={picked.wineId} wine={picked} wanted={wanted} onChoose={onChoose} onRetry={turn} onBack={() => pick(null)} /> : null}
      {picked?.from === "catalog" ? <EntryPanel wine={picked} leaving={words.leaving} onMoved={turn} onPick={pick} onChoose={onChoose} isBusy={isBusy} onBusy={setIsBusy} onBack={() => pick(null)} onLeave={onClose} /> : null}
    </SafetySheet>
  );
}

function Found({ text, words, isTyping, onLeave, onRetry, onPick }: { text: string; words: WineChoiceWords; isTyping: () => boolean; onLeave: () => void; onRetry: () => void; onPick: (wine: FoundWine) => void }) {
  const { list, refused, retry, isGoingOn, more } = useFound({ text });
  const pages = list?.wines.filter((wine) => wine.from === "page") ?? [];
  const entries = list?.wines.filter((wine) => wine.from === "catalog") ?? [];
  const count = pages.length + entries.length;
  const rows = useRef<HTMLDivElement>(null);
  /** The first of the rows that "Show more" is to bring: the button goes with them. */
  const awaited = useRef<number | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  // More rows, or a problem in place of the button for more, can come under the finger.
  const settledPress = useSettledPress(`${count} ${refused?.code}`);
  const isHere = count > 0;
  const goTo = useEffectEvent((place: HTMLElement | null | undefined) => { if (!isTyping()) place?.focus(); });
  // A keyboard on the screen would stay open over the list.
  useLayoutEffect(() => { if (isHere) goTo(said.current); }, [isHere]);
  // The button for more went with its failure.
  useEffect(() => { if (refused && awaited.current !== null) goTo(again.current); }, [refused]);
  useEffect(() => {
    if (awaited.current === null || count <= awaited.current) return;
    goTo(rows.current?.querySelectorAll<HTMLElement>("[data-row]")[awaited.current]);
    awaited.current = null;
  }, [count]);
  const status = list === null ? refused ? "" : "Looking for wines…" : isGoingOn ? "Looking for more wines…"
    : count === 0 ? "No wine found. Check the spelling, or leave out a word." : `${count === 1 ? "1 wine" : `${count} wines`}${list.next === null ? "" : ", and there are more"}.`;
  return (
    <div className="grid gap-sm" onClickCapture={settledPress}>
      <p ref={said} role="status" tabIndex={-1} className={`${SOFT} focus-ring`}>{status}</p>
      {count > 0 ? (
        <div ref={rows} className={styles.found}>
          {pages.length > 0 ? (
            <ul aria-label={words.list}>
              {pages.map((wine) => <li key={keyOf(wine)}><button type="button" data-row data-wine={keyOf(wine)} className={`${styles.pick} focus-ring-inset`} onClick={() => onPick(wine)}><About wine={wine} /></button></li>)}
            </ul>
          ) : null}
          {entries.length > 0 ? (
            <>
              <p className={SOFT}>{pages.length > 0 ? "" : "No page here fits. "}These come from a catalog. Choose one to add it.</p>
              <ul aria-label="Wines from a catalog">
                {entries.map((wine) => <li key={keyOf(wine)}><button type="button" data-row data-wine={keyOf(wine)} className={`${styles.pick} focus-ring-inset`} onClick={() => onPick(wine)}><About wine={wine} /></button></li>)}
              </ul>
            </>
          ) : null}
          {list?.next && !refused ? <PressButton size="sm" className="my-sm" busy={isGoingOn} onClick={() => { awaited.current = count; more(); }}>Show more</PressButton> : null}
        </div>
      ) : null}
      {list && count === 0 ? <p className={SOFT}>You can add it yourself. {words.then}{words.leaving ? ` ${words.leaving}` : ""}</p> : null}
      {list && count === 0 ? <Link href={ADD_ADDRESS} onClick={guardedFromSheet(ADD_ADDRESS, onLeave)} className={TEXT_LINK}>Add a wine</Link> : null}
      {/* The button goes while it tries, so the focus waits at the line that says how it stands. */}
      {refused ? <Failed refused={refused} again={again} retry={() => { if (list) awaited.current = count; said.current?.focus({ preventScroll: true }); onRetry(); retry(); }} /> : null}
    </div>
  );
}

/** The vintages of one page, newest first. The wine can go without one at any time, also while they are on their way. One that was `wanted` goes along, or is said to be missing. */
function Vintages({ wine, wanted, onChoose, onRetry, onBack }: { wine: PageWine; wanted: Vintage | null; onChoose: Choose; onRetry: () => void; onBack: () => void }) {
  const [tries, setTries] = useState(0);
  const [read, setRead] = useState<{ page: WinesRead<"wine"> | null; refused: Refused | null }>({ page: null, refused: null });
  const said = useRef<HTMLParagraphElement>(null);
  // The vintages come in above the way back.
  const settledPress = useSettledPress(`${read.page?.wineId} ${read.refused?.code}`);
  const { page, refused } = read;
  // A page can have been merged into another one since. Its own names and ids count then.
  const { wineId, producer, name } = page ?? wine;
  const choose = (vintage: Vintage | null, editionId: string | null) => onChoose({ wineId, editionId, words: wineWords({ producer, name, vintage }) });
  const arrived = useEffectEvent((next: WinesRead<"wine">) => {
    const found = next.vintages.find(({ vintage }) => vintage === wanted);
    // There is nothing to choose, or it was chosen before, so the press on the wine was the choice.
    if (found || (wanted === null && next.vintages.length === 0)) onChoose({ wineId: next.wineId, editionId: found?.editionId ?? null, words: wineWords({ ...next, vintage: wanted }) });
    else setRead({ page: next, refused: null });
  });
  useEffect(() => {
    const stop = new AbortController();
    void readWine(wine.wineId, null, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      if (sent.ok) arrived(sent.data.body); else setRead({ page: null, refused: sent });
    });
    return () => stop.abort();
  }, [wine.wineId, tries]);

  // They come from old to new, and then non-vintage.
  const years = [...page?.vintages ?? []].reverse();
  const isGone = refused?.code === "WINES_NOT_FOUND";
  const missing = wanted === null ? "" : `Its page doesn’t list ${wanted === "non_vintage" ? "it as non-vintage" : wanted}. `;
  const status = page === null ? "Looking for its vintages…" : `${missing}${years.length === 0 ? "It has no vintages yet." : years.length === 1 ? "1 vintage." : `${years.length} vintages.`}`;
  return (
    <div className="grid justify-items-start gap-sm" onClickCapture={settledPress}>
      {isGone ? null : <PressButton onClick={() => choose(null, null)}>Without a vintage</PressButton>}
      <p ref={said} role="status" tabIndex={-1} className={`${SOFT} focus-ring`}>{refused ? "" : status}</p>
      {refused ? <Failed refused={refused} retry={() => { said.current?.focus({ preventScroll: true }); setRead({ page: null, refused: null }); setTries(tries + 1); onRetry(); }} /> : null}
      {years.length > 0 ? (
        <ul aria-label="Vintages" className={styles.years}>
          {years.map(({ editionId, vintage }) => <li key={editionId}><PressButton onClick={() => choose(vintage, editionId)}>{vintageWords(vintage)}</PressButton></li>)}
        </ul>
      ) : null}
      <PressButton size="sm" onClick={onBack}>Back to the wines</PressButton>
    </div>
  );
}
