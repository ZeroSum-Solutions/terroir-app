"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";

import type { Audience } from "@/domains/pilot/people/port";
import { starsInWords } from "@/domains/pilot/reviews/port";
import { guarded } from "@/lib/pilot/guarded-link";

import type { Refused } from "./reviews-api";
import { AUDIENCE_WORDS } from "./review-words";

/** What the Reviews panels share. */

export const RISK_NOTICE = "rounded-md border border-risk-ink/30 bg-risk-wash px-sm py-xs text-control text-risk-ink";
const TEXT_LINK = "inline-flex min-h-11 items-center font-medium underline focus-ring";

/** "4.5 of 5 stars", with the number first and large. */
export function Stars({ halfStars }: { halfStars: number }) {
  const [figure, ...rest] = starsInWords(halfStars).split(" ");
  return <span className="text-control"><span className="font-serif text-subheading tabular-nums">{figure}</span> {rest.join(" ")}</span>;
}

/** Of several empty lines in a row one is shown, also when they hold spaces. */
const folded = (text: string) => text.replace(/\n(?:[^\S\n]*\n){2,}/g, "\n\n");
/** The start of a long note: ten lines, and no more than 500 characters. Else one note could be as long as the page. */
function startOf(text: string): string {
  const start = text.split("\n").slice(0, 10).join("\n");
  return start.length <= 500 ? start : start.slice(0, 500).replace(/\s+\S{0,40}$/, "");
}

/** What a person wrote, as text only, with its line breaks. The rest of a long one is a press away. */
export function Note({ children }: { children: string }) {
  const [isOpen, setOpen] = useState(false);
  const text = folded(children), start = startOf(text), isLong = start.length < text.length;
  return (
    <>
      <p className="mt-xs whitespace-pre-line wrap-anywhere text-control">{isLong && !isOpen ? `${start} …` : text}</p>
      {isLong ? <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} className={TEXT_LINK}>{isOpen ? "Show less" : "Show all of it"}</button> : null}
    </>
  );
}

/** That a review is not in the average, and the label of one by the producer's own people. */
export function Counting({ byProducer, counted }: { byProducer: boolean; counted: boolean }) {
  if (byProducer) return <p className="mt-xs font-medium">Has worked with this wine’s producer. Not counted in the average.</p>;
  return counted ? null : <p className="mt-xs text-ink-soft">Not counted in the average.</p>;
}

const seenBy = (audience: Audience) => `Who can see it: ${AUDIENCE_WORDS[audience].name.toLowerCase()}.`;
/**
 * Who sees the writer's own review. One that every member could open and that still doesn't count, without the label or a closed
 * profile, belongs to somebody who took their consent back: then nobody else sees it.
 */
export function sightWords({ audience, byProducer, counted }: { audience: Audience; byProducer: boolean; counted: boolean }, isFormer = false): string {
  const isOpen = audience === "everyone" || audience === "members";
  return isOpen && !counted && !byProducer && !isFormer ? "Nobody else sees it while you haven’t agreed to the member terms." : seenBy(audience);
}

/** Whether the person is still where they pressed: nothing has the focus, because a button loses it while it is busy, or `place` does. */
export function focusIsFree(place: Element | null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || place?.contains(active) === true;
}

/** Comes back to this page, with the wine that is open on it. */
export const signInHere = () => `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;

/** A link inside the app. It asks first when the page still holds words that aren't saved. */
export function AppLink({ href, className = TEXT_LINK, children }: { href: string; className?: string; children: ReactNode }) {
  return <Link href={href} className={className} onClick={guarded(href)}>{children}</Link>;
}

/** Where a person can settle what stopped them, by the code of the refusal. */
const WAY_OUT: Record<string, { href: string; words: string }> = {
  PEOPLE_NOT_JOINED: { href: "/pilot/people/join", words: "Join" },
  PEOPLE_AGE_NEEDED: { href: "/pilot/people/me", words: "Open your profile" },
  PEOPLE_CONSENT_NEEDED: { href: "/pilot/people/me", words: "Open your profile" },
  SAFETY_SUSPENDED: { href: "/pilot/safety", words: "See the decision" },
};

/** Why something was not saved, or may not have been. It takes the focus that the pressed button lost while it was busy, unless the person went on to something else. */
export function Problem({ problem }: { problem: Refused }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focusIsFree(box.current?.closest("form") ?? box.current?.parentElement ?? null)) box.current?.focus(); }, [problem]);
  const out = problem.code === "SETUP_AUTH_REQUIRED" ? { href: signInHere(), words: "Sign in" } : Object.hasOwn(WAY_OUT, problem.code) ? WAY_OUT[problem.code] : null;
  return (
    <div ref={box} role="alert" tabIndex={-1} className={`${RISK_NOTICE} focus-ring`}>
      <p>{problem.words}</p>
      {/* Beside this tab, which holds the words that couldn't be saved. */}
      {out ? <a href={out.href} target="_blank" rel="noopener" className={TEXT_LINK}>{out.words} in another tab</a> : null}
    </div>
  );
}
