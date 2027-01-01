"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type Ref, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { CATALOGS, FIND_TEXT_MAX, FITS, findTextSchema, vintageWords, WINE_STYLES, wineWords, type FoundWine, type Vintage, type WinesRead } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { SafetySheet } from "../../safety/safety-sheet";
import { useSettledPress } from "../../safety/settled-press";
import { mayPass } from "../../setup/held-screen";
import { INPUT, type Refused } from "../../setup/setup-api";
import { ADD_ADDRESS } from "../../wines/find-address";
import { keyOf, useFound } from "../../wines/use-found";
import { entryAddress, readWine } from "../../wines/wines-api";
import inbox from "../inbox.module.css";
import styles from "./chat.module.css";
import type { ChosenWine } from "./outbox";

/** The second half of a double tap comes within this. */
const DOUBLE_TAP_MS = 400;
const SOFT = "text-control text-ink-soft";
const TEXT_LINK = "inline-flex min-h-11 items-center justify-self-start text-control font-medium underline underline-offset-2 focus-ring";
const PHOTOS_GO = "What you wrote stays here. Your photos don’t, so add them again when you come back.";
type PageWine = Extract<FoundWine, { from: "page" }>;
type Choose = (wine: ChosenWine) => void;

/** Finds a wine for a message, and then its vintage. Only a wine that has a page can go into one: the other person opens it there. */
export function WineChoice({ hasPhotos, opener, onChoose, onClose }: {
  /** The message has photos, which don't stay when the page is left. */ hasPhotos: boolean;
  opener: RefObject<HTMLButtonElement | null>; onChoose: Choose; onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  /** Each search starts a new list, also one for the same words. */
  const [search, setSearch] = useState<{ text: string; typed: string; round: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<PageWine | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  /** Each time that the list goes, for a search or to try again. The sheet is lower then, and a second tap would hit what is beside it. */
  const [turns, setTurns] = useState(0);
  const turn = () => setTurns((count) => count + 1);
  /** The person went to the field after the last search began. */
  const cameBack = useRef(false);
  /** The wine whose vintages were shown. */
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
    <SafetySheet title={picked === null ? "Choose a wine" : `Which vintage of ${wineWords({ ...picked, vintage: null })}?`} opener={opener} notice={String(turns)} onClose={onClose}>
      <form ref={panel} role="search" noValidate aria-label="Wines" hidden={picked !== null} className="grid gap-sm" onSubmit={find}>
        <div>
          <label htmlFor={`${id}-text`} className="text-control">Producer, wine or year</label>
          <input ref={field} id={`${id}-text`} type="text" value={typed} maxLength={FIND_TEXT_MAX} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" className={INPUT}
            aria-invalid={problem !== null || undefined} aria-describedby={problem !== null ? `${id}-problem` : undefined} onFocus={() => { cameBack.current = true; }} onChange={(event) => { setTyped(event.target.value); setProblem(null); }} />
          {problem !== null ? <p id={`${id}-problem`} role="alert" className={`${inbox.problem} mt-xs text-control`}>{problem}</p> : null}
        </div>
        <div className={styles.actions}><PressButton type="submit">Find wines</PressButton><PressButton onClick={onClose}>Close</PressButton></div>
        {search ? <Found key={search.round} text={search.text} hasPhotos={hasPhotos} isTyping={isTyping} onRetry={turn} onPick={(wine) => { from.current = wine.wineId; setPicked(wine); }} /> : null}
      </form>
      {picked ? <Vintages key={picked.wineId} wine={picked} onChoose={onChoose} onBack={() => setPicked(null)} /> : null}
    </SafetySheet>
  );
}

/** The second half of a double tap that closes the sheet would hit what it stood over: a message, or the button that sends one. */
function useSecondTapHeld() {
  useEffect(() => () => {
    const until = performance.now() + DOUBLE_TAP_MS;
    // The focus moves with the first of these two.
    const parts = ["mousedown", "click"] as const;
    const held = (event: MouseEvent) => {
      if (performance.now() > until) return parts.forEach((part) => window.removeEventListener(part, held, true));
      // `detail` is 0 for a press that came from the keyboard or a screen reader.
      if (event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const part of parts) window.addEventListener(part, held, true);
  }, []);
}

function About({ wine }: { wine: FoundWine }) {
  const { producer, name, style, region, country, years, fit } = wine;
  const about = [style && WINE_STYLES[style], region, country, years && (years.first === years.last ? years.first : `${years.first} to ${years.last}`)].filter(Boolean).join(", ");
  return (
    <>
      <span className="text-control font-medium">{name}</span>
      <span className="text-control">{producer}</span>
      {about ? <span className="text-body-sm text-ink-soft">{about}</span> : null}
      <span className="text-body-sm text-ink-soft">{fit && fit !== "exact" ? `${FITS[fit]}. ` : ""}{wine.from === "page" ? wine.origin.name : `From ${CATALOGS[wine.entry.catalog].name}`}</span>
    </>
  );
}

function Found({ text, hasPhotos, isTyping, onRetry, onPick }: { text: string; hasPhotos: boolean; isTyping: () => boolean; onRetry: () => void; onPick: (wine: PageWine) => void }) {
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
            <ul aria-label="Wines that can go into a message">
              {pages.map((wine) => <li key={keyOf(wine)}><button type="button" data-row data-wine={wine.wineId} className={`${styles.pick} focus-ring-inset`} onClick={() => onPick(wine)}><About wine={wine} /></button></li>)}
            </ul>
          ) : null}
          {entries.length > 0 ? (
            <>
              <p className={SOFT}>{pages.length > 0 ? "These have no page here yet." : "No page here fits. These are in a catalog."} Open one and add it. Then you can choose it in your message.{hasPhotos ? ` ${PHOTOS_GO}` : ""}</p>
              <ul aria-label="Wines without a page">
                {entries.map((wine) => <li key={keyOf(wine)}><Link href={entryAddress(wine.entry, null)} onClick={guarded(entryAddress(wine.entry, null))} prefetch={false} data-row className={`${styles.pick} focus-ring-inset`}><About wine={wine} /></Link></li>)}
              </ul>
            </>
          ) : null}
          {list?.next && !refused ? <PressButton size="sm" className="my-sm" busy={isGoingOn} onClick={() => { awaited.current = count; more(); }}>Show more</PressButton> : null}
        </div>
      ) : null}
      {list && count === 0 && hasPhotos ? <p className={SOFT}>You can add it yourself. {PHOTOS_GO}</p> : null}
      {list && count === 0 ? <Link href={ADD_ADDRESS} onClick={guarded(ADD_ADDRESS)} className={TEXT_LINK}>Add a wine</Link> : null}
      {/* The button goes while it tries, so the focus waits at the line that says how it stands. */}
      {refused ? <Failed refused={refused} again={again} retry={() => { if (list) awaited.current = count; said.current?.focus({ preventScroll: true }); onRetry(); retry(); }} /> : null}
    </div>
  );
}

function Failed({ refused, again, retry }: { refused: Refused; again?: Ref<HTMLButtonElement>; retry: () => void }) {
  return (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className={`${inbox.problem} text-control`}>{refused.message}</p>
      {mayPass(refused) ? <PressButton ref={again} size="sm" onClick={retry}>Try again</PressButton> : null}
    </div>
  );
}

/** The vintages of one page, newest first. The wine can go without one at any time, also while they are on their way. */
function Vintages({ wine, onChoose, onBack }: { wine: PageWine; onChoose: Choose; onBack: () => void }) {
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
    // There is nothing to choose, so the press on the wine was the choice.
    if (next.vintages.length === 0) onChoose({ wineId: next.wineId, editionId: null, words: wineWords({ ...next, vintage: null }) });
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
  return (
    <div className="grid justify-items-start gap-sm" onClickCapture={settledPress}>
      {isGone ? null : <PressButton onClick={() => choose(null, null)}>Without a vintage</PressButton>}
      <p ref={said} role="status" tabIndex={-1} className={`${SOFT} focus-ring`}>{refused ? "" : page === null ? "Looking for its vintages…" : years.length === 1 ? "1 vintage." : `${years.length} vintages.`}</p>
      {refused ? <Failed refused={refused} retry={() => { said.current?.focus({ preventScroll: true }); setRead({ page: null, refused: null }); setTries(tries + 1); }} /> : null}
      {years.length > 0 ? (
        <ul aria-label="Vintages" className={styles.years}>
          {years.map(({ editionId, vintage }) => <li key={editionId}><PressButton onClick={() => choose(vintage, editionId)}>{vintageWords(vintage)}</PressButton></li>)}
        </ul>
      ) : null}
      <PressButton size="sm" onClick={onBack}>Back to the wines</PressButton>
    </div>
  );
}
