"use client";

import { useEffect, useState, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { vintageWords, type WinesRead } from "@/domains/pilot/wines/port";
import { recheckAccount } from "@/lib/pilot/page-account";
import { maybeDone, useKeyed, wordsAfter } from "../people/use-command";
import { SafetySheet, SheetProblem } from "../safety/safety-sheet";
import { PageFacts, rowOf, titleOf } from "./page-facts";
import { FIELDS, valueOf } from "./wine-facts";
import { readWine, sendDecision } from "./wines-api";

export type Pair = WinesRead<"merges">["merges"][number];
type Wine = WinesRead<"wine">;
type Pages = { goes: Wine; stays: Wine };
/** Two pages of one wine often have the same names. */
export const haveOneTitle = ({ goes, stays }: Pair | Pages) => titleOf(goes) === titleOf(stays);
/** How the sheet closed. `gone`: the pair doesn't wait any more. `unsure`: a press was sent, and nobody knows whether it was saved. */
export type Decided = "merged" | "kept" | "gone" | "unsure";

const inWords = (things: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(things);

/**
 * Both pages as they stand now, and null until they are read. They are read again when `check` grows: the list can be old, and the server
 * can't tell on what a yes rests.
 */
function usePages({ goes, stays }: Pair, check: number) {
  const [again, setAgain] = useState(0), stamp = `${check} ${again}`, one = goes.wineId, other = stays.wineId;
  const [read, setRead] = useState<{ stamp: string; pages: Pages | null; isGone: boolean; problem: string | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([one, other].map((id) => readWine(id, null, controller.signal))).then(([first, second]) => {
      if (controller.signal.aborted) return;
      const pages = first.ok && second.ok ? { goes: first.data.body, stays: second.data.body } : null;
      const refused = [first, second].flatMap((sent) => sent.ok ? [] : [sent]);
      // An id that answers another page was merged, and a hidden page isn't found.
      const isGone = refused.some(({ code }) => code === "WINES_NOT_FOUND") || (pages !== null && (pages.goes.wineId !== one || pages.stays.wineId !== other));
      setRead({ stamp, pages, isGone, problem: refused[0]?.message ?? null });
    });
    return () => controller.abort();
  }, [one, other, stamp]);
  const now = read?.stamp === stamp ? read : null;
  return { pages: now === null || now.isGone ? null : now.pages, isGone: now?.isGone ?? false, problem: now?.problem ?? null, retry: () => setAgain(again + 1) };
}

/** What a yes does to these two pages. */
function Effects({ goes, stays }: Pages) {
  const sameTitle = haveOneTitle({ goes, stays });
  const has = new Set(stays.vintages.map(({ vintage }) => vintage)), brings = goes.vintages.flatMap(({ vintage }) => has.has(vintage) ? [] : [vintageWords(vintage)]);
  const said = new Set(stays.facts.map(({ field }) => field)), lost = goes.facts.flatMap((fact) => said.has(fact.field) ? [] : [`${FIELDS[fact.field].toLowerCase()} ${valueOf(fact)}`]);
  return (
    <ul className="grid list-disc gap-xs pl-md wrap-anywhere">
      <li>{sameTitle ? "The first page" : <b className="font-semibold">{titleOf(goes)}</b>} goes. Nobody can see what it says any more.{lost.length > 0 ? ` Only this page says: ${inWords(lost)}. That is lost.` : ""}</li>
      <li>{sameTitle ? "The second page" : <b className="font-semibold">{titleOf(stays)}</b>} stays, with its own names and facts.{brings.length > 0 ? ` It gets the vintages that it lacks: ${inWords(brings)}.` : " It gets no new vintage."}</li>
      <li>Old links, and the bottles, reviews and posts of the page that goes, lead to the page that stays. If somebody reviewed the same vintage on both pages, or both wines as a whole, only their later review shows.</li>
      {goes.checked && !stays.checked ? <li>A moderator checked the page that goes, and nobody checked the one that stays. That check is lost.</li> : null}
      {sameTitle ? null : <li>For now, a search for names that only the page that goes has can miss the wine. So the better-known names should stay.</li>}
      {goes.producer === stays.producer ? null : <li>The page of a producer lists wines by the producer’s name. So this wine can leave the page of {goes.producer}.</li>}
    </ul>
  );
}

/**
 * Where a moderator says whether two pages are one wine. A yes can't be taken back, so the sheet reads both pages first and says what it
 * does to them. After an answer that never came, the same press sends the same command again, which does nothing twice.
 */
export function MergeSheet({ pair, accountId, check, opener, onClose }: {
  pair: Pair; accountId: string; /** Grows each time the server has named who is here. */ check: number; opener: RefObject<HTMLElement | null>; /** Null when nothing was sent. */ onClose: (decided: Decided | null) => void;
}) {
  const { mergeId } = pair, { pages, retry, ...reading } = usePages(pair, check);
  const { sending, run } = useKeyed(accountId, recheckAccount);
  const [pressed, setPressed] = useState<boolean | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [isOver, setIsOver] = useState(false);
  /** Something was sent that may have been saved. */
  const [unsure, setUnsure] = useState(false);
  async function decide(accept: boolean) {
    setPressed(accept);
    setProblem(null);
    const sent = await run(`merge ${mergeId}`, { mergeId, accept }, (operationKey) => sendDecision(accountId, operationKey, mergeId, accept));
    if (sent === null) return;
    if (sent.ok) return onClose(sent.data.outcome === "merged" ? "merged" : "kept");
    if (sent.code === "WINES_MERGE_GONE" || sent.code === "WINES_NOT_FOUND") return setIsOver(true);
    // The page hides this, and finds out who is here now.
    if (sent.status === 401) recheckAccount();
    setUnsure(unsure || maybeDone(sent));
    setProblem(wordsAfter(unsure, sent));
  }
  // While something is on its way, its own answer says what became of the pair.
  if (isOver || (reading.isGone && !sending)) return (
    <SafetySheet title="Nothing more to decide" opener={opener} onClose={() => onClose("gone")}>
      <p>This pair was answered already, or one of its pages is hidden or became part of another.</p>
      <div><PressButton onClick={() => onClose("gone")}>Close</PressButton></div>
    </SafetySheet>
  );
  return (
    // A press right after something on the sheet has changed does nothing.
    <SafetySheet title="Are these one wine?" opener={opener} notice={`${problem} ${reading.problem} ${pages?.goes.factsVersion} ${pages?.stays.factsVersion}`} busy={sending} onClose={() => onClose(unsure ? "unsure" : null)}>
      <div className="grid gap-sm text-control sm:grid-cols-2">
        {([["This page goes", pages ? rowOf(pages.goes) : pair.goes], ["This page stays", pages ? rowOf(pages.stays) : pair.stays]] as const).map(([says, page]) => (
          <div key={page.wineId} className="min-w-0 rounded-card border border-rule p-sm">
            <h3 className="text-ledger font-semibold">{says}</h3>
            <PageFacts page={page} />
          </div>
        ))}
      </div>
      {pages ? (
        <div className="grid gap-xs text-control">
          <h3 className="font-semibold">If you say yes</h3>
          <Effects {...pages} />
          <p className="font-semibold">Nobody can undo a yes.</p>
          <h3 className="mt-xs font-semibold">If you say no</h3>
          <p>Both pages stay as they are. Say no too when they are one wine but the wrong page would go: then somebody can suggest it the other way round.</p>
        </div>
      ) : reading.problem ? (
        <div className="grid justify-items-start gap-sm"><SheetProblem>{reading.problem}</SheetProblem><PressButton onClick={retry}>Read both pages again</PressButton></div>
      ) : <p role="status" className="text-control text-ink-soft">Reading both pages…</p>}
      {problem ? <SheetProblem>{problem}</SheetProblem> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton tone="danger" busy={sending && pressed === true} disabled={sending || pages === null} onClick={() => void decide(true)}>{sending && pressed ? "Making them one…" : "Yes, make them one wine"}</PressButton>
        <PressButton busy={sending && pressed === false} disabled={sending} onClick={() => void decide(false)}>No, keep both pages</PressButton>
        <PressButton disabled={sending} onClick={() => onClose(unsure ? "unsure" : null)}>Not now</PressButton>
      </div>
    </SafetySheet>
  );
}
