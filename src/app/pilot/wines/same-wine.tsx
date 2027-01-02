"use client";

import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FIND_TEXT_MAX, type WinesRead } from "@/domains/pilot/wines/port";
import { recheckAccount } from "@/lib/pilot/page-account";
import type { Refused } from "../people/form-parts";
import { useKeyed } from "../people/use-command";
import { focusIsFree } from "../people/use-focus-trail";
import { useSettledPress } from "../safety/settled-press";
import { CARD } from "../setup/setup-api";
import { FindPage } from "./find-page";
import { PageFacts, rowOf, type PageRow } from "./page-facts";
import { RefusedAdd } from "./refused-add";
import { sendSuggestion } from "./wines-api";

type Wine = WinesRead<"wine">;
type Props = { wine: Wine; accountId: string; /** Where to come back to after signing in. */ page: string };
const SAID = {
  suggested: "Thank you. A moderator compares the two pages and decides.",
  unchanged: "Somebody said this already, and a moderator will decide. Which page would stay is as they said it.",
};

/**
 * For whoever sees that this wine has a second page. Equal names never prove it, so the person finds the other page, compares the two
 * and says which one should stay. A moderator decides. Mounted afresh for another wine and another account.
 */
export function SameWine(props: Props) {
  const [isOpen, setIsOpen] = useState(false), [said, setSaid] = useState<string | null>(null);
  const part = useRef<HTMLDivElement>(null), hasMoved = useRef(false);
  const settledPress = useSettledPress(isOpen);
  // What was pressed is gone, so the focus goes to what took its place.
  useEffect(() => { if (hasMoved.current && !isOpen && focusIsFree()) part.current?.querySelector<HTMLElement>("p, button")?.focus(); }, [isOpen]);
  function close(words: string | null) { hasMoved.current = true; setSaid(words); setIsOpen(false); }
  return (
    <div ref={part} onClickCapture={settledPress} className="grid justify-items-start gap-sm">
      {isOpen ? <Suggest {...props} onClose={close} /> : (
        <>
          {said ? <p role="status" tabIndex={-1} className="rounded-md bg-ready-wash px-sm py-xs text-ready-ink outline-none">{said}</p> : null}
          <PressButton onClick={() => setIsOpen(true)}>This wine has another page too</PressButton>
        </>
      )}
    </div>
  );
}

function Suggest({ wine, accountId, page, onClose }: Props & { onClose: (said: string | null) => void }) {
  const title = useId(), heading = useRef<HTMLHeadingElement>(null), note = useRef<HTMLDivElement>(null);
  const [other, setOther] = useState<PageRow | null>(null);
  /** The names of this wine first, because its other page often has nearly the same. */
  const [text, setText] = useState(() => `${wine.producer} ${wine.name}`.slice(0, FIND_TEXT_MAX).trim());
  const { sending, run } = useKeyed(accountId, recheckAccount);
  const [refused, setRefused] = useState<Refused | null>(null), [pressed, setPressed] = useState<string | null>(null);
  const settledPress = useSettledPress(other);
  useEffect(() => { heading.current?.focus(); }, [other]);
  useEffect(() => { if (refused && focusIsFree()) note.current?.focus(); }, [refused]);

  async function suggest(goes: PageRow, stays: PageRow) {
    setRefused(null);
    setPressed(stays.wineId);
    const pair = { wineId: goes.wineId, intoId: stays.wineId };
    const sent = await run("suggest_merge", pair, (operationKey) => sendSuggestion(accountId, operationKey, pair.wineId, pair.intoId));
    if (sent === null) return;
    if (sent.ok) return onClose(SAID[sent.data.outcome]);
    // The page hides what is the last person's own, and finds out who is here now.
    if (sent.status === 401) recheckAccount();
    setRefused(sent);
  }
  /** The page that is open. */ const here = rowOf(wine);
  return (
    <section aria-labelledby={title} onClickCapture={settledPress} className={`${CARD} grid w-full gap-md`}>
      <h2 id={title} ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">{other ? "Which page should stay?" : "Find the other page"}</h2>
      {other === null ? <FindPage text={text} not={wine.wineId} onFind={setText} onChoose={(row) => { setRefused(null); setOther(row); }} /> : (
        <>
          <p>Compare the producer, the style and the place first. One producer can sell a red and a white under one name.</p>
          <p>If a moderator agrees, the page that stays gets every vintage of the other one, and old links lead to it. The other one goes, with its names. So keep the page with the better-known names.</p>
          <ul aria-labelledby={title} className="grid gap-md sm:grid-cols-2">
            {([["The page you are on", here, other], ["The page you found", other, here]] as const).map(([says, stays, goes]) => (
              <li key={stays.wineId} className="grid min-w-0 content-between gap-sm rounded-card border border-rule p-sm">
                <div><p className="text-ledger font-semibold">{says}</p><PageFacts page={stays} /></div>
                <div><PressButton busy={sending && pressed === stays.wineId} disabled={sending} aria-label={`Keep this page: ${says}`} onClick={() => void suggest(goes, stays)}>Keep this page</PressButton></div>
              </li>
            ))}
          </ul>
          {refused ? <div ref={note} tabIndex={-1} className="grid justify-items-start gap-sm outline-none"><RefusedAdd refused={refused} page={page} /></div> : null}
        </>
      )}
      <div className="flex flex-wrap gap-xs">
        {other ? <PressButton disabled={sending} onClick={() => { setRefused(null); setOther(null); }}>Choose another page</PressButton> : null}
        <PressButton disabled={sending} onClick={() => onClose(null)}>Cancel</PressButton>
      </div>
    </section>
  );
}
