"use client";

import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { AroundSheets } from "../safety/safety-sheet";
import { Moved } from "../safety/settled-press";
import { PRIMARY_LINK, useLeaveGuardWithWords } from "../setup/setup-api";
import { focusIsFree, useFocusKept } from "./focus";
import { ClearedMore, HOLDS, KeepingProvider, TypedWords, usePage, useStaysUntil, type Keep, type Unsent } from "./held-words";
import type { Refused } from "./market-api";
import { AppLink, BesideLink, COLLECTION, RISK_NOTICE, TEXT_LINK } from "./market-parts";

/** What a screen shows for what it read, and for a no. */

/** Comes back to this page, with what is open on it. */
export const signInHere = () => `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;

export function Failed({ words, onRetry }: { words: string; onRetry: () => void }) {
  // This goes as soon as it is pressed, and what stands below it comes up under the finger.
  const moved = useContext(Moved);
  return (
    <div className="grid justify-items-start gap-sm rounded-card bg-risk-wash p-md">
      <p role="alert" className="text-control text-risk-ink">{words}</p>
      <PressButton onClick={() => { moved(); onRetry(); }}>Try again</PressButton>
    </div>
  );
}

/** Where a person can settle what stopped them, by the code of the refusal. */
const WAY_OUT: Record<string, { href: string; words: string }> = {
  PEOPLE_NOT_JOINED: { href: "/pilot/people/join", words: "Join" },
  PEOPLE_AGE_NEEDED: { href: "/pilot/people/me", words: "Open your profile" },
  PEOPLE_CONSENT_NEEDED: { href: "/pilot/people/me", words: "Open your profile" },
  SAFETY_SUSPENDED: { href: "/pilot/safety", words: "See the decision" },
};
const wayOut = (code: string) => (Object.hasOwn(WAY_OUT, code) ? WAY_OUT[code] : null);

/** Stands in place of what could not be read, or above what was read before, with the way on. Only an answer that never came is worth another try. */
export function NotRead({ problem, isOld = false, isPart = false, isHolding = false, elsewhere, onRetry }: {
  problem: Refused; isOld?: boolean; /** The page has more on it, with a main button of its own. */ isPart?: boolean; /** The page still holds words that weren't sent, so the way out opens beside it. */ isHolding?: boolean;
  /** Where to go on when there is nothing to settle. */ elsewhere?: ReactNode; onRetry: () => void;
}) {
  if (problem.code === "unknown") return <Failed words={isOld ? `${problem.words} What you see below may be old.` : problem.words} onRetry={onRetry} />;
  const out = wayOut(problem.code);
  return (
    <div className="grid justify-items-start gap-md">
      {/* Nothing is wrong with a part that isn't open yet. */}
      {problem.code === "SAFETY_NOT_OPEN" ? <p role="status" className="text-body-lg">{problem.words}</p> : <p role="alert" className={RISK_NOTICE}>{problem.words}</p>}
      {out && isHolding ? <BesideLink look={PRIMARY_LINK} href={out.href}>{out.words}</BesideLink>
        : out ? <AppLink primary={!isPart} href={out.href}>{out.words}</AppLink> : problem.code === "not_ready" ? null : elsewhere ?? <AppLink href={COLLECTION}>Go to your collection</AppLink>}
    </div>
  );
}

const NOTHING: Record<string, Unsent> = {};
/**
 * What one read gave. It stays when it can't be read again, and then the page says that it may be old. A refusal takes it away. Words
 * that were typed in it and not sent stay on show then, and the forms with them, out of sight, until the person drops them or can go on.
 */
export function Loaded<Body>({ of: { body, problem, read }, elsewhere, children }: {
  of: { body: Body | null; problem: Refused | null; read: () => Promise<void> }; elsewhere?: ReactNode; children: (body: Body) => ReactNode;
}) {
  const place = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState(body);
  if (body !== null && body !== last) setLast(body);
  const [unsent, setUnsent] = useState(NOTHING);
  const keep = useCallback<Keep>((id, words) => setUnsent((all) => {
    if (words !== null) return { ...all, [id]: words };
    if (!(id in all)) return all;
    const { [id]: _, ...others } = all;
    return others;
  }), []);
  const typed = Object.entries(unsent), isAway = body === null && last !== null && typed.length > 0;
  const [drops, setDrops] = useState(0);
  const held = useLeaveGuardWithWords(isAway, HOLDS);

  // A sheet that is open in what is away would still block everything beside it.
  const around = useContext(AroundSheets);
  const page = usePage(), staysUntil = useStaysUntil();
  const [told, setTold] = useState<{ words: string; until: number } | null>(null);
  const say = useCallback((words: string) => setTold({ words, until: staysUntil() }), [staysUntil]);
  // A refusal takes away what was here, and the focus with it.
  const had = useRef(false);
  useEffect(() => {
    if (body !== null) had.current = true;
    if (body !== null || !problem || !had.current || place.current?.closest("[hidden]")) return;
    had.current = false;
    if (focusIsFree(null, place.current)) place.current?.focus();
  });
  useFocusKept(place);
  const shown = body ?? (isAway ? last : null);
  return (
    <div ref={place} tabIndex={-1} className="grid gap-md focus-ring">
      {problem ? <NotRead problem={problem} isOld={body !== null} isHolding={isAway} elsewhere={elsewhere} onRetry={() => void read()} /> : null}
      <p role="status" className="text-control text-ink-soft empty:hidden">{body === null && !problem ? "Loading…" : told && page.views <= told.until ? told.words : null}</p>
      {isAway ? (
        <div className="grid justify-items-start gap-sm">
          {typed.map(([id, { words, isUnsure, says }]) => <TypedWords key={id} says={says ?? (isUnsure ? "We don’t know if this was saved:" : "This wasn’t saved:")} words={words} />)}
          {held}
          <PressButton onClick={() => { setDrops(drops + 1); place.current?.focus(); }}>Drop what I typed</PressButton>
        </div>
      ) : null}
      {shown !== null ? <div hidden={isAway}><AroundSheets value={isAway ? "stuck" : around}><KeepingProvider value={{ keep, isAway, say }}><ClearedMore by={drops}>{children(shown)}</ClearedMore></KeepingProvider></AroundSheets></div> : null}
    </div>
  );
}

/** Why something was not saved, or may not have been. It takes the focus that the pressed button lost while it was busy, unless the person went on to something else. */
export function Problem({ problem, settle }: { problem: Refused; /** Where this very problem can be settled. */ settle?: { href: string; words: string } }) {
  const box = useRef<HTMLDivElement>(null);
  // Once for each time it is shown. Its words can change under somebody who has gone on, when a doubt is settled.
  const seen = useRef<Refused["code"] | null>(null);
  useEffect(() => {
    if (seen.current === problem.code || box.current?.closest("[hidden]")) return;
    seen.current = problem.code;
    if (focusIsFree(box.current?.closest("form") ?? box.current?.parentElement ?? null, box.current)) box.current?.focus();
  });
  const out = settle ?? (problem.code === "SETUP_AUTH_REQUIRED" ? { href: signInHere(), words: "Sign in" } : wayOut(problem.code));
  return (
    <div ref={box} role="alert" tabIndex={-1} className={`${RISK_NOTICE} focus-ring`}>
      <p>{problem.words}</p>
      {out ? <BesideLink look={TEXT_LINK} href={out.href}>{out.words}</BesideLink> : null}
      {problem.code === "MARKET_TERMS_CHANGED" ? <button type="button" className={TEXT_LINK} onClick={() => window.location.reload()}>Reload this page</button> : null}
    </div>
  );
}
