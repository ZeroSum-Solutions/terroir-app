"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { MEMBER_ORIGIN, type FactField, type WinesRead } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { recheckAccount } from "@/lib/pilot/page-account";
import { OK_NOTICE, RISK_NOTICE } from "../people/form-parts";
import { maybeDone, useKeyed, wordsAfter } from "../people/use-command";
import { focusIsFree } from "../people/use-focus-trail";
import { useSettledPress } from "../safety/settled-press";
import { CARD } from "../setup/setup-api";
import { REVIEW_PAGES } from "./find-address";
import { FIELDS, valueOf } from "./wine-facts";
import { sendCheck } from "./wines-api";

/** After these the page isn't the one that they compared any more. */
const PAGE_CHANGED = ["WINES_FACTS_CHANGED", "WINES_MERGE_GONE"];

/**
 * For a moderator who compares a page with its label. What they tick goes, and the rest, the names too, counts as checked. The server
 * decides who may. The page can be read again meanwhile and say something else then. Nothing changes under their eyes: they are told,
 * and go on to what it says now themselves. `onSaved` has the page read again. Mounted afresh for another wine and another account.
 * `isMerged`: the page that they came to check is part of this one now, which they have not compared yet.
 */
export function CheckPage({ wine, accountId, isMerged, onSaved }: { wine: WinesRead<"wine">; accountId: string; isMerged: boolean; onSaved: () => void }) {
  const { sending, run } = useKeyed(accountId, recheckAccount);
  /** The page as they compare it, or null before they have said that they compare this one. */
  const [compared, setCompared] = useState(isMerged ? null : wine);
  const [wrong, setWrong] = useState<FactField[]>([]);
  const [problem, setProblem] = useState<string | null>(null), [unsure, setUnsure] = useState(false), [done, setDone] = useState<string | null>(null);
  const isOld = wine.factsVersion !== compared?.factsVersion && !sending && done === null;
  const heading = useRef<HTMLHeadingElement>(null), line = useRef<HTMLParagraphElement>(null);
  const settledPress = useSettledPress(`${compared?.factsVersion} ${isOld} ${done}`);
  // They came for this, and it stands far down the page.
  useEffect(() => { heading.current?.focus(); }, [compared]);
  // A tap on a phone moves no focus, so it can still be on the heading.
  useEffect(() => {
    if (!(problem || done || isOld) || !(focusIsFree() || document.activeElement === heading.current)) return;
    // What stands above it can change too, so it comes well into view.
    line.current?.focus({ preventScroll: true });
    line.current?.scrollIntoView({ block: "center" });
  }, [problem, done, isOld]);

  async function save() {
    if (sending || compared === null) return;
    setProblem(null);
    // In the order of the page, so that the same ticks are the same command.
    const dropped = compared.facts.flatMap(({ field }) => wrong.includes(field) ? [field] : []), { wineId, factsVersion } = compared;
    const sent = await run("check_wine", { wineId, factsVersion, dropped }, (operationKey) => sendCheck(accountId, operationKey, wineId, factsVersion, dropped));
    if (sent === null) return;
    if (sent.ok) {
      setDone(dropped.length === 0 ? "Saved. The names and the facts count as checked now." : `Saved. What you ticked is gone: ${namesOf(dropped)}. The rest counts as checked now.`);
      return onSaved();
    }
    // The page hides what is the last person's own, and finds out who is here now.
    if (sent.status === 401) recheckAccount();
    if (PAGE_CHANGED.includes(sent.code)) onSaved();
    setUnsure(unsure || maybeDone(sent));
    setProblem(wordsAfter(unsure, sent));
  }
  function startOver() { setCompared(wine); setWrong([]); setProblem(null); setUnsure(false); }

  return (
    <section aria-labelledby="check-page" onClickCapture={settledPress} className={`${CARD} grid justify-items-start gap-md`}>
      <h2 id="check-page" ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">Check this page</h2>
      {done !== null ? <p ref={line} tabIndex={-1} role="status" className={`${OK_NOTICE} outline-none`}>{done}</p> : compared === null || isOld ? (
        <>
          <p ref={line} tabIndex={-1} role="alert" className={`${RISK_NOTICE} outline-none`}>
            {compared === null ? "The page that you came to check is part of this one now. A check doesn’t carry over, so compare this page if you want to check it."
              : `The page says something else now than when you opened it.${unsure ? " You sent a check and got no answer, so that may be why." : ""} Look at it again before you save anything.`}
          </p>
          <PressButton onClick={startOver}>{compared === null ? "Compare this page" : "Compare it again"}</PressButton>
        </>
      ) : (
        // Not a form: Enter on a box would save.
        <div aria-busy={sending || undefined} className="grid justify-items-start gap-md">
          <p>For moderators. Compare this with the label, or with what the producer says.</p>
          <p className="font-medium wrap-anywhere">{compared.producer}, {compared.name}</p>
          {compared.facts.length === 0 ? <p className="text-ink-soft">The page gives no style, place or grapes.</p> : (
            <fieldset disabled={sending} className="min-w-0">
              <legend className="font-semibold">Tick what is wrong</legend>
              {compared.facts.map((fact) => (
                <label key={fact.field} className="flex min-h-11 items-center gap-sm">
                  <input type="checkbox" checked={wrong.includes(fact.field)} className="size-5 shrink-0 focus-ring"
                    onChange={({ target }) => setWrong(target.checked ? [...wrong, fact.field] : wrong.filter((field) => field !== fact.field))} />
                  <span className="min-w-0 wrap-anywhere">{FIELDS[fact.field]}: {valueOf(fact)}</span>
                </label>
              ))}
            </fieldset>
          )}
          <ul className="grid list-disc gap-xs pl-md">
            <li>What you tick goes, and nobody can put it back.</li>
            <li>The names and everything else then count as checked. The vintages don’t.</li>
            <li>If the producer or the wine has the wrong name, don’t save this.</li>
            {compared.origin.name === MEMBER_ORIGIN.name ? null : <li>A newer version of {compared.origin.name} doesn’t change the page after that.</li>}
            <li>Another moderator has to decide about reports of this page after that.</li>
            {compared.checked ? <li>A moderator checked this page before. You can only take more away.</li> : null}
          </ul>
          {problem ? <p ref={line} tabIndex={-1} role="alert" className={`${RISK_NOTICE} outline-none`}>{problem}</p> : null}
          <PressButton tone="primary" busy={sending} onClick={() => void save()}>{sending ? "Saving…" : wrong.length === 0 ? "All of this is right" : "Remove these, the rest is right"}</PressButton>
        </div>
      )}
      <Link href={REVIEW_PAGES} onClick={guarded(REVIEW_PAGES)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2 focus-ring">Check another page</Link>
    </section>
  );
}

const namesOf = (fields: FactField[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(fields.map((field) => FIELDS[field].toLowerCase()));
