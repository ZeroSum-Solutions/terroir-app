"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { NOT_THESE_MAX, vintageWords, wineWords, type Vintage, type WineEntry } from "@/domains/pilot/wines/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { confirmAccount, sessionCount } from "@/lib/pilot/page-account";

import { maybeDone, useKeyed } from "../people/use-command";
import { focusIsFree } from "../safety/free-focus";
import { SheetProblem } from "../safety/safety-sheet";
import { useSettledPress } from "../safety/settled-press";
import { INPUT, useSessionRevision, type Refused } from "../setup/setup-api";
import { entryAddress, readEntry, sendWine, type AddCommand, type AddResult } from "../wines/wines-api";
import type { ChosenWine } from "./chat/outbox";
import { guardedFromSheet } from "./from-sheet";
import { About, Failed, SOFT, TEXT_LINK, type EntryWine, type PageWine } from "./wine-choice-parts";
import styles from "./wine-choice.module.css";

type SameNames = Extract<AddResult, { outcome: "choose" }>["pages"];
type Next = {
  /** This wine's page, when somebody made one, or one with the same names, and the vintage that was picked here. */ onPick: (page: PageWine, vintage: Vintage | null) => void;
  /** It has a page now. */ onChoose: (wine: ChosenWine) => void;
  /** The sheet stays open while it is sent: the answer has to be seen. */ onBusy: (isBusy: boolean) => void;
};

/** A wine that only a catalog lists. It can be chosen once it has a page, which the person makes here with a press of its own. */
export function EntryPanel({ wine, leaving, isBusy, onMoved, onBack, onLeave, ...next }: Next & {
  wine: EntryWine; /** What the page below loses when a link leaves it. */ leaving?: string; isBusy: boolean; /** What is on the sheet gets another place, so that a second tap would hit something else. */ onMoved: () => void; onBack: () => void; onLeave: () => void;
}) {
  const { changes } = useSessionRevision();
  const [tries, setTries] = useState(0);
  /** Each answer belongs to one try and one sign-in: after another, it is not known who is here. */
  const stamp = `${changes} ${tries}`;
  const [read, setRead] = useState<{ stamp: string; entry: WineEntry | null; accountId: string | null; refused: Refused | null } | null>(null);
  /** It stays through another look at the catalog. */
  const [vintage, setVintage] = useState<Vintage | null>(null);
  /** Sent without an answer. The same command goes again, so that nothing is added twice. */
  const [sent, setSent] = useState<{ stamp: string; command: AddCommand | null }>({ stamp, command: null });
  const said = useRef<HTMLParagraphElement>(null), shownStamp = useRef(stamp);
  const { catalog, entryId } = wine.entry;
  const arrived = useEffectEvent((entry: WineEntry, accountId: string | null) => {
    // Somebody made its page since the list was read.
    if (entry.wineId !== null) next.onPick({ from: "page", wineId: entry.wineId, producer: entry.producer, name: entry.name }, vintage);
    else {
      setRead({ stamp, entry, accountId, refused: null });
      // The catalog can have dropped it since it was picked.
      if (!entry.vintages.some((one) => one.vintage === vintage)) setVintage(null);
    }
  });
  useEffect(() => {
    const stop = new AbortController(), started = sessionCount();
    void readEntry({ catalog, entryId }, stop.signal).then((answer) => {
      if (stop.signal.aborted || started !== sessionCount()) return;
      if (!answer.ok) return setRead({ stamp, entry: null, accountId: null, refused: answer });
      if (answer.data.accountId === null || confirmAccount(answer.data.accountId)) arrived(answer.data.body, answer.data.accountId);
    });
    return () => stop.abort();
  }, [catalog, entryId, stamp]);
  // What had the focus can go when it is looked up again.
  useLayoutEffect(() => {
    if (shownStamp.current === stamp) return;
    shownStamp.current = stamp;
    if (focusIsFree(null)) said.current?.focus({ preventScroll: true });
  }, [stamp]);

  const { entry = null, accountId = null, refused = null } = read?.stamp === stamp ? read : {};
  // A visitor is asked for their age before they can see it. Somebody whose sign-in ended here was never asked as one.
  const isVisitor = entry !== null ? accountId === null : refused?.code === AGE_NEEDED;
  const stuck = sent.stamp === stamp ? sent.command : null;
  const signIn = "Sign in on its catalog page to add it.";
  const status = entry === null ? refused === null ? "Looking it up in the catalog…" : isVisitor ? signIn : ""
    : stuck ? "" : `Nobody has added it from this catalog yet. ${isVisitor ? signIn : "When you add it, it gets a page that everyone can open."}`;
  // What can be pressed comes in above the way back.
  const settledPress = useSettledPress(`${stamp} ${entry === null} ${refused?.code}`);
  const again = () => { setTries((count) => count + 1); onMoved(); }, address = entryAddress(wine.entry, null), leave = guardedFromSheet(address, onLeave);
  return (
    <div className="grid justify-items-start gap-sm" onClickCapture={settledPress}>
      <p ref={said} role="status" tabIndex={-1} className={`${SOFT} focus-ring`}>{status}</p>
      {refused && !isVisitor ? <Failed refused={refused} retry={again} /> : null}
      {entry !== null && accountId !== null ? <AddEntry key={`${accountId} ${stamp}`} entry={entry} accountId={accountId} vintage={vintage} onVintage={setVintage} stuck={stuck} onStuck={(command) => setSent({ stamp, command })} onMoved={onMoved} onAgain={again} {...next} /> : null}
      {entry !== null || isVisitor ? (
        <>
          {isVisitor && !leaving ? null : <p className={SOFT}>{[isVisitor ? "" : "Its catalog page says more about it.", leaving].filter(Boolean).join(" ")}</p>}
          <Link href={address} aria-disabled={isBusy || undefined} onClick={(event) => { if (isBusy) event.preventDefault(); else leave(event); }} prefetch={false} className={TEXT_LINK}>Open its catalog page</Link>
        </>
      ) : null}
      <PressButton size="sm" disabled={isBusy} onClick={onBack}>Back to the wines</PressButton>
    </div>
  );
}

/** Adds the page, with the vintage if one is chosen, and then the wine is chosen. Pages with the same names are looked at first. */
function AddEntry({ entry: { entry, vintages }, accountId, vintage, onVintage, stuck, onStuck, onMoved, onAgain, onPick, onChoose, onBusy }: Next & {
  entry: WineEntry; accountId: string; vintage: Vintage | null; onVintage: (vintage: Vintage | null) => void;
  stuck: AddCommand | null; onStuck: (command: AddCommand | null) => void; onMoved: () => void; /** Somebody else is signed in now, or nobody. */ onAgain: () => void;
}) {
  const { sending, run } = useKeyed(accountId, onAgain);
  const [problem, setProblem] = useState<string | null>(null);
  const [same, setSame] = useState<{ pages: SameNames; notThese: string[] }>({ pages: [], notThese: [] });
  const title = useRef<HTMLHeadingElement>(null), id = useId();
  const settledPress = useSettledPress(`${same.notThese.length} ${problem}`);
  useLayoutEffect(() => { onBusy(sending); return () => onBusy(false); }, [sending, onBusy]);
  useEffect(() => { if (same.pages.length > 0) title.current?.focus(); }, [same]);

  async function send(command: AddCommand) {
    setProblem(null);
    const sent = await run("add_wine", command, (operationKey) => sendWine(accountId, operationKey, command));
    if (!sent) return;
    if (!sent.ok && sent.code === "SETUP_AUTH_REQUIRED") return onAgain();
    onStuck(maybeDone(sent) ? command : null);
    onMoved();
    if (!sent.ok) return setProblem(sent.message);
    if (sent.data.outcome === "choose") return setSame({ pages: sent.data.pages, notThese: [...command.notThese, ...sent.data.pages.map(({ wineId }) => wineId)] });
    const { wineId, editionId } = sent.data.wine;
    onChoose({ wineId, editionId, words: wineWords(sent.data.wine) });
  }
  return (
    <div className="grid w-full justify-items-start gap-sm" onClickCapture={settledPress}>
      {vintages.length > 0 ? (
        <div className="w-full">
          <label htmlFor={`${id}-vintage`} className="text-control">Vintage</label>
          <select id={`${id}-vintage`} className={INPUT} value={vintage ?? ""} disabled={sending || stuck !== null}
            onChange={({ target: { value } }) => { setProblem(null); onVintage(vintages.find((one) => String(one.vintage) === value)?.vintage ?? null); }}>
            <option value="">Without a vintage</option>
            {/* They come from old to new, and then non-vintage. */}
            {[...vintages].reverse().map((one) => <option key={one.vintage} value={one.vintage}>{vintageWords(one.vintage)}</option>)}
          </select>
        </div>
      ) : null}
      {same.pages.length > 0 ? (
        <div className="w-full">
          <h3 ref={title} tabIndex={-1} className="text-control font-medium focus-ring">Is it one of these?</h3>
          <p className={SOFT}>Members added wines with the same names. {stuck ? "" : "Nothing was added yet. "}If you see this wine, choose it.</p>
          <ul aria-label="Wines with the same names" className={styles.found}>
            {same.pages.map((page) => <li key={page.wineId}><button type="button" disabled={sending} className={`${styles.pick} focus-ring-inset`} onClick={() => onPick(page, vintage)}><About wine={page} /></button></li>)}
          </ul>
        </div>
      ) : null}
      {problem !== null ? <SheetProblem>{problem}</SheetProblem> : null}
      {same.notThese.length > NOT_THESE_MAX ? <p className="text-control">Too many wines here have these names, so another one can’t be added.</p>
        : <PressButton tone="primary" busy={sending} onClick={() => void send(stuck ?? { kind: "add_wine", wine: entry, vintage, notThese: same.notThese })}>{sending ? "Adding…" : stuck ? "Try again" : same.pages.length > 0 ? "None of these, add it" : "Add this wine"}</PressButton>}
    </div>
  );
}
