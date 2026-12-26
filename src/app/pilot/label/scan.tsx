"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { LABEL_REFUSALS, type LabelFound } from "@/domains/pilot/label/port";
import { FIND_TEXT_MAX } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { guarded } from "@/lib/pilot/guarded-link";
import { recheckAccount } from "@/lib/pilot/page-account";
import { HeldScreen } from "../setup/held-screen";
import { INPUT } from "../setup/setup-api";
import { photoProblem, readLabel, sendLabelPhoto, type Refused } from "./label-api";
import { dropSearch, keepSearch, lastSearch, takePlace } from "./last-search";
import { MatchList } from "./match-list";
import { PhotoChooser } from "./photo-chooser";
import { AGE_UNKNOWN, useWhoIsHere } from "./use-who-is-here";

const SOFT = "text-control text-ink-soft";
const RISK = "rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none";
const HERE = encodeURIComponent("/pilot/label");
const SIGN_IN = { href: `/login?next=${HERE}`, words: "Sign in" };
const AGE = { href: `/pilot/age?next=${HERE}`, words: "Confirm your age" };
const PROFILE = { href: "/pilot/people/me", words: "Open your profile" };
/** Where a person can end a refusal themselves. */
const WAYS_OUT: Readonly<Record<string, readonly { href: string; words: string }[]>> = {
  [AGE_NEEDED]: [AGE],
  [AGE_UNKNOWN]: [AGE, SIGN_IN],
  SETUP_AUTH_REQUIRED: [SIGN_IN],
  SETUP_ACTOR_DISABLED: [{ href: "/pilot/account", words: "Open your account" }],
  PEOPLE_AGE_NEEDED: [PROFILE],
  PEOPLE_CONSENT_NEEDED: [PROFILE],
  PEOPLE_NOT_JOINED: [{ href: "/pilot/people/join", words: "Finish joining" }],
};
/** After these, the page asks again who is here and whether photos can be read. */
const ASK_AGAIN: readonly string[] = [ACCOUNT_CHANGED, "SETUP_AUTH_REQUIRED", "LABEL_READER_OFF"];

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

/** One thing at a time: a photo that is read, or words that are looked up. `count` tells two refusals with the same words apart. */
type Work =
  | { state: "idle" | "reading" | "looking" } | { state: "found"; found: LabelFound; /** The words were read from a photo. */ read: boolean }
  | { state: "refused"; refused: Refused; photo: boolean; count: number };

function Finder({ accountId, photos, shown, onStart }: { accountId: string | null; photos: boolean; shown: boolean; onStart: () => void }) {
  const id = useId();
  const [before] = useState(() => lastSearch(accountId));
  const [hadPhotos] = useState(photos);
  const [words, setWords] = useState(before?.words ?? "");
  /** How often the button was pressed without words. */
  const [empty, setEmpty] = useState(0);
  const [work, setWork] = useState<Work>(before ? { state: "found", found: before, read: false } : { state: "idle" });
  const field = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  const current = useRef<AbortController | null>(null);
  const refusals = useRef(0);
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

  /** What still runs is never shown, because the person has asked for something else since. */
  function begin(state: "idle" | "reading" | "looking"): AbortController {
    current.current?.abort();
    current.current = new AbortController();
    dropSearch();
    setEmpty(0);
    setWork({ state });
    onStart();
    return current.current;
  }
  const refuse = (refused: Refused, photo: boolean) => setWork({ state: "refused", refused, photo, count: refusals.current += 1 });

  async function read(photo: File) {
    if (accountId === null) return;
    const problem = photoProblem(photo);
    const stop = begin(problem ? "idle" : "reading");
    if (problem) return refuse({ ok: false, code: "file", words: problem }, true);
    const got = await sendLabelPhoto(accountId, photo, stop).catch(() => null);
    // Not `stop.signal`, because the time limit stops it too, and that is said.
    if (got === null || current.current !== stop) return;
    if (!got.ok) {
      refuse(got, true);
      if (ASK_AGAIN.includes(got.code)) recheckAccount();
      return;
    }
    setWords(got.value);
    await find(got.value, true);
  }

  async function find(text: string, read = false) {
    const { signal } = begin("looking");
    const got = await readLabel(text, signal).catch(() => null);
    if (got === null || signal.aborted) return;
    if (got.ok ? got.value.accountId !== accountId : got.code === AGE_NEEDED) {
      // Not the person this page is for. Every part of it asks who is here now, and this one starts over and says why.
      setWork({ state: "idle" });
      recheckAccount();
    } else if (got.ok) {
      setWork({ state: "found", found: got.value.found, read });
    } else refuse(got, false);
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
      {!photos ? (
        // Somebody who has just sent a photo has to hear it, and the button that they were on is gone.
        hadPhotos ? <Said words={LABEL_REFUSALS.LABEL_READER_OFF.message} takesFocus={shown} /> : <p className={SOFT}>{LABEL_REFUSALS.LABEL_READER_OFF.message}</p>
      ) : accountId === null ? (
        <div className="grid justify-items-start gap-sm">
          <p className={SOFT}>Sign in to take a photo of the label. You can type the words without signing in.</p>
          <a href={SIGN_IN.href} className={SECONDARY_LINK}>{SIGN_IN.words}</a>
        </div>
      ) : (
        <div className="grid gap-sm">
          <PhotoChooser reading={work.state === "reading"} onPhoto={(photo) => void read(photo)} onStop={() => begin("idle")} />
          {work.state === "refused" && work.photo && <div key={work.count} ref={answer}><Refusal refused={work.refused} /></div>}
        </div>
      )}
      <form onSubmit={submit} noValidate className="grid justify-items-start gap-sm">
        <div className="w-full">
          <label htmlFor={`${id}-words`} className="text-control">Words on the label</label>
          <input ref={field} id={`${id}-words`} type="text" value={words} maxLength={FIND_TEXT_MAX} className={INPUT} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"
            aria-describedby={`${id}-help${empty ? ` ${id}-empty` : ""}`} aria-invalid={empty > 0 || undefined}
            onChange={(event) => { setWords(event.target.value); setEmpty(0); if (work.state === "reading") begin("idle"); }} />
          <p id={`${id}-help`} className={`mt-xs ${SOFT}`}>The producer, the wine and the year, as far as you can read them.</p>
          {/* A new line each time, or somebody who is in the field already hears nothing. */}
          {empty > 0 && <p key={empty} id={`${id}-empty`} role="alert" className={`mt-xs ${RISK}`}>Type some words from the label first.</p>}
        </div>
        <PressButton type="submit" tone="primary" size="lg">Find wines</PressButton>
      </form>
      <p ref={status} role="status" className={SOFT}>{statusOf(work)}</p>
      {work.state === "refused" && !work.photo && <div ref={answer}><Refusal refused={work.refused} /></div>}
      {work.state === "found" && <MatchList found={work.found} top={answer} onOpen={() => keepSearch(accountId, work.found)} />}
    </div>
  );
}

function statusOf(work: Work): string {
  if (work.state === "looking") return "Looking for wines…";
  if (work.state !== "found") return "";
  const count = work.found.matches.length;
  const words = count === 0 ? "No wine found." : count === 1 ? "1 wine could be it." : `${count} wines could be it.`;
  return work.read ? `${words} Check the words that we read, and correct them if you need to.` : words;
}
