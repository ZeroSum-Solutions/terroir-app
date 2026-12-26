"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { LABEL_REFUSALS, type LabelFound } from "@/domains/pilot/label/port";
import { FIND_TEXT_MAX } from "@/domains/pilot/wines/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { guarded } from "@/lib/pilot/guarded-link";
import { recheckAccount } from "@/lib/pilot/page-account";
import { HeldScreen } from "../setup/held-screen";
import { INPUT } from "../setup/setup-api";
import { readLabel, type Refused } from "./label-api";
import { dropSearch, keepSearch, lastSearch, takePlace } from "./last-search";
import { MatchList } from "./match-list";
import { AGE_UNKNOWN, useWhoIsHere } from "./use-who-is-here";

const SOFT = "text-control text-ink-soft";
const RISK = "rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none";
const HERE = encodeURIComponent("/pilot/label");
const AGE = { href: `/pilot/age?next=${HERE}`, words: "Confirm your age" };
/** Where a person can end a refusal themselves. */
const WAYS_OUT: Readonly<Record<string, readonly { href: string; words: string }[]>> = {
  [AGE_NEEDED]: [AGE],
  [AGE_UNKNOWN]: [AGE, { href: `/login?next=${HERE}`, words: "Sign in" }],
  PEOPLE_AGE_NEEDED: [{ href: "/pilot/people/me", words: "Open your profile" }],
};

export function Scan() {
  const { here, held, refused, notice, first, unsay } = useWhoIsHere();
  const shown = held === null;
  if (first) return <p role="status" className={SOFT}>Loading…</p>;
  return (
    <HeldScreen held={held} onRetry={recheckAccount}>
      {refused && <Refusal key={refused.code} refused={refused} takesFocus={shown} />}
      {here && (
        <div className="grid gap-lg">
          {notice && <Said key={`said-${here.visit}`} words={notice} takesFocus={shown} />}
          <Finder key={here.visit} accountId={here.accountId} photos={here.photos} shown={shown} onStart={unsay} />
        </div>
      )}
    </HeldScreen>
  );
}

/**
 * Black on pink. It takes the focus, once, when what the person was using is gone from the page. That brings it into view and has
 * it read out. A hidden line can do neither, so `takesFocus` waits until the page is shown.
 */
function Said({ words, takesFocus = false }: { words: string; takesFocus?: boolean }) {
  const line = useRef<HTMLParagraphElement>(null);
  const done = useRef(false);
  useEffect(() => {
    if (!takesFocus || done.current) return;
    done.current = true;
    if (document.activeElement === document.body) line.current?.focus();
  }, [takesFocus]);
  return <p ref={line} tabIndex={-1} role="alert" className={RISK}>{words}</p>;
}

function Refusal({ refused: { code, words }, takesFocus }: { refused: Refused; takesFocus?: boolean }) {
  const ways = Object.hasOwn(WAYS_OUT, code) ? WAYS_OUT[code] : [];
  return (
    <div className="grid justify-items-start gap-sm">
      <Said words={words} takesFocus={takesFocus} />
      {ways.length > 0 && <div className="flex flex-wrap gap-sm">
        {/* Plain link for /login, which is a document-only entrance. */}
        {ways.map((way) => (way.href.startsWith("/login") ? <a key={way.href} href={way.href} className={SECONDARY_LINK}>{way.words}</a>
          : <Link key={way.href} href={way.href} onClick={guarded(way.href)} className={SECONDARY_LINK}>{way.words}</Link>))}
      </div>}
    </div>
  );
}

type Work = { state: "idle" | "looking" } | { state: "refused"; refused: Refused } | { state: "found"; found: LabelFound };

function Finder({ accountId, photos, shown, onStart }: { accountId: string | null; photos: boolean; shown: boolean; onStart: () => void }) {
  const id = useId();
  const [before] = useState(() => lastSearch(accountId));
  const [words, setWords] = useState(before?.words ?? "");
  /** How often the button was pressed without words. */
  const [empty, setEmpty] = useState(0);
  const [work, setWork] = useState<Work>(before ? { state: "found", found: before } : { state: "idle" });
  const field = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  // After Back, the page is where it was when the person opened a wine.
  useEffect(() => {
    const place = before && takePlace();
    if (place) window.scrollTo(0, place);
  }, [before]);
  // On a small phone, what is said and found comes below the screen's edge. The focus stays where it is.
  const inView = useRef(work);
  useEffect(() => {
    if (!shown || inView.current === work) return;
    inView.current = work;
    (work.state === "looking" ? status : answer).current?.scrollIntoView?.({ block: "nearest" });
  }, [shown, work]);

  async function find(text: string) {
    // What still runs is never shown, because the person has asked for something else since.
    current.current?.abort();
    const { signal } = current.current = new AbortController();
    dropSearch();
    setWork({ state: "looking" });
    onStart();
    const got = await readLabel(text, signal).catch(() => null);
    if (got === null || signal.aborted) return;
    if (got.ok ? got.value.accountId !== accountId : got.code === AGE_NEEDED) {
      // Not the person this page is for. Every part of it asks who is here now, and this one starts over and says why.
      setWork({ state: "idle" });
      recheckAccount();
    } else if (got.ok) {
      setWork({ state: "found", found: got.value.found });
    } else setWork({ state: "refused", refused: got });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = words.trim();
    if (text !== "") return void find(text);
    setEmpty((count) => count + 1);
    field.current?.focus();
  }

  return (
    <div className="grid gap-lg">
      {!photos && <p className={SOFT}>{LABEL_REFUSALS.LABEL_READER_OFF.message}</p>}
      <form onSubmit={submit} noValidate className="grid justify-items-start gap-sm">
        <div className="w-full">
          <label htmlFor={`${id}-words`} className="text-control">Words on the label</label>
          <input ref={field} id={`${id}-words`} type="text" value={words} maxLength={FIND_TEXT_MAX} className={INPUT} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"
            aria-describedby={`${id}-help${empty ? ` ${id}-empty` : ""}`} aria-invalid={empty > 0 || undefined}
            onChange={(event) => { setWords(event.target.value); setEmpty(0); }} />
          <p id={`${id}-help`} className={`mt-xs ${SOFT}`}>The producer, the wine and the year, as far as you can read them.</p>
          {/* A new line each time, or somebody who is in the field already hears nothing. */}
          {empty > 0 && <p key={empty} id={`${id}-empty`} role="alert" className={`mt-xs ${RISK}`}>Type some words from the label first.</p>}
        </div>
        <PressButton type="submit" tone="primary" size="lg">Find wines</PressButton>
      </form>
      <p ref={status} role="status" className={SOFT}>{statusOf(work)}</p>
      {work.state === "refused" && <div ref={answer}><Refusal refused={work.refused} /></div>}
      {work.state === "found" && <MatchList found={work.found} top={answer} onOpen={() => keepSearch(accountId, work.found)} />}
    </div>
  );
}

function statusOf(work: Work): string {
  if (work.state === "looking") return "Looking for wines…";
  if (work.state !== "found") return "";
  const count = work.found.matches.length;
  return count === 0 ? "No wine found." : count === 1 ? "1 wine could be it." : `${count} wines could be it.`;
}
