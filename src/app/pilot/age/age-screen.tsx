"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState, type MouseEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { NOT_ALLOWED } from "@/lib/pilot/account-contract";
import { AGE_COOKIE_DAYS, AGE_RULE, ageStandingSchema, type AgeStanding } from "@/lib/pilot/age-contract";
import { guarded } from "@/lib/pilot/guarded-link";
import { isPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";
import styles from "../service/pilot-flow.module.css";
import { PRIMARY_LINK } from "../setup/setup-api";

const AGE = AGE_RULE.minimumAge;
const PROFILE = "/pilot/people/me";
const NO_ANSWER = "We couldn't reach Terroir. Check your connection, then press Yes again.";
const UNAVAILABLE = "Something went wrong on our side. Press Yes again in a moment.";
const RULE_CHANGED = "The age rule changed after you opened this page. Reload it, then answer again.";
const COOKIE_REFUSED = "Your browser didn't keep the cookie, so we can't open the next page. Allow cookies for Terroir, then press Yes again.";
/** A second tap this soon was meant for what stood there before. */
const DOUBLE_TAP_MS = 400;
const YES_LIMIT_MS = 30_000;

type View = "asking" | "no" | "kept" | "browser" | "account" | "member";
const TITLE: Record<View, string> = {
  asking: `Are you ${AGE} or older?`, no: `These pages are for people ${AGE} or older`, kept: "Thank you",
  browser: "You already answered", account: "You already answered", member: "Your account needs your answer",
};

/** Whose yes is there, or the words to show when that can't be told. */
async function readStanding(signal?: AbortSignal): Promise<AgeStanding | string> {
  try {
    const response = await readFetch("/api/pilot/age", { cache: "no-store", signal });
    const parsed = response.ok ? ageStandingSchema.safeParse(await response.json()) : null;
    return parsed?.success ? parsed.data : UNAVAILABLE;
  } catch { return NO_ANSWER; }
}

function viewFor({ confirmedBy, account }: AgeStanding): View {
  return confirmedBy === "account" ? "account" : account === "joined" ? "member" : confirmedBy === "browser" ? "browser" : "asking";
}

/** Sends a yes and reads back what the browser holds, or gives the words to show. Sending it twice does no harm. */
async function sendYes(signal: AbortSignal): Promise<AgeStanding | string> {
  try {
    const response = await fetch("/api/pilot/age", {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", cache: "no-store", redirect: "error",
      signal, body: JSON.stringify({ oldEnough: true, ruleVersion: AGE_RULE.version }),
    });
    if (response.status === 403) return NOT_ALLOWED;
    if (response.status === 409) return RULE_CHANGED;
    if (!response.ok) return UNAVAILABLE;
  } catch { return NO_ANSWER; }
  const standing = await readStanding(signal);
  // A cookie never counts for a member, so allowing cookies would not help them: they answer on their profile.
  return typeof standing !== "string" && standing.confirmedBy === null && standing.account !== "joined" ? COOKIE_REFUSED : standing;
}

export function AgeScreen({ next }: { next: string }) {
  const router = useRouter();
  const [view, setView] = useState<View>("asking");
  const [signedIn, setSignedIn] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  /** The yes that is under way. It belongs to whoever pressed it. */
  const sent = useRef<AbortController | null>(null);
  const changedAt = useRef(-Infinity);
  const takesFocus = useRef(false);
  const screen = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const yesButton = useRef<HTMLButtonElement>(null);
  const focusIsHere = () => screen.current?.contains(document.activeElement) ?? false;
  const focusIsFree = () => document.activeElement === document.body || focusIsHere();

  /** After a press, focus follows to the new heading, unless the person has gone on to something else, such as Ask. */
  function show(to: View, focus = focusIsFree()) { changedAt.current = performance.now(); takesFocus.current = focus; setProblem(null); setSaid(""); setView(to); }

  /** The page asks by itself. It never undoes what the person just pressed. */
  const arrived = useEffectEvent((standing: AgeStanding | string) => {
    if (typeof standing === "string") return;
    setSignedIn(standing.account !== "none");
    if (view === "no" || view === "kept" || sent.current) return;
    const to = viewFor(standing);
    if (to === view) return;
    show(to, focusIsHere());
    setSaid(TITLE[to]);
  });
  /** Someone else may be here now. Nothing of the last person stays, not even while the next answer is on its way. */
  const startOver = useEffectEvent(() => {
    // Stopped, and not only ignored, so that a cookie still on its way isn't kept for the next person.
    sent.current?.abort(); sent.current = null;
    setSending(false); setSignedIn(false); setProblem(null); setSaid("");
    // Set even when it is the question already: an answer that came just now may still be about to take its place.
    if (view === "asking") setView("asking");
    else { show("asking", focusIsHere()); setSaid(TITLE.asking); }
  });
  useEffect(() => {
    let reading: AbortController | undefined;
    const read = () => {
      reading?.abort();
      const { signal } = reading = new AbortController();
      void readStanding(signal).then((standing) => { if (!signal.aborted) arrived(standing); });
    };
    const session = (event: Event) => { if (!isPilotVisibilityCheck(event)) startOver(); read(); };
    read();
    window.addEventListener("terroir:session-changed", session);
    return () => { reading?.abort(); sent.current?.abort(); sent.current = null; window.removeEventListener("terroir:session-changed", session); };
  }, []);
  useEffect(() => {
    // Ask may have opened to say what leaving would lose. It holds the focus then.
    if (takesFocus.current && !document.querySelector('[role="dialog"]')) heading.current?.focus();
    takesFocus.current = false;
  }, [view]);
  // The button is disabled while it is busy, and that drops the keyboard's place.
  useEffect(() => { if (problem && document.activeElement === document.body) yesButton.current?.focus(); }, [problem]);

  async function yes() {
    if (sent.current) return;
    const mine = sent.current = new AbortController();
    const limit = setTimeout(() => mine.abort(), YES_LIMIT_MS);
    setSending(true); setProblem(null); setSaid("Saving your answer…");
    const answer = await sendYes(mine.signal);
    clearTimeout(limit);
    // The session changed or the page was left meanwhile, so this answer is about nobody who is here.
    if (sent.current !== mine) return;
    sent.current = null; setSending(false);
    if (typeof answer === "string") { setSaid(""); setProblem(answer); return; }
    setSignedIn(answer.account !== "none");
    if (viewFor(answer) !== "browser") { show(viewFor(answer)); return; }
    show("kept");
    // This page leaves the history, so Back from the next one doesn't return to it. Go on stays as the way when that doesn't open.
    if (requestWorkspaceNavigation(next)) router.replace(next);
  }
  function tap(event: MouseEvent) {
    if (performance.now() - changedAt.current < DOUBLE_TAP_MS) { event.preventDefault(); event.stopPropagation(); }
  }

  return (
    <main ref={screen} className={styles.flow} onClickCapture={tap}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 ref={heading} tabIndex={-1} className="font-serif focus-ring">{TITLE[view]}</h1>
          <p>{view === "asking" ? `The next pages are about wine. They are for people who are ${AGE} or older. We take your word for it. We don't ask for your birth date or an ID.`
            : view === "no" ? "We didn't save your answer."
              : view === "account" ? `Your account says you are ${AGE} or older.`
                : view === "member" ? "You joined Terroir, so your answer about your age is kept with your account. Give it there, then come back."
                  : `This browser holds your answer that you are ${AGE} or older.`}</p>
        </header>
        <p role="status" className="sr-only">{said}</p>
        {view === "asking" ? (
          <>
            <div className="flex flex-col gap-sm sm:flex-row">
              <PressButton ref={yesButton} tone="primary" size="lg" busy={sending} onClick={() => void yes()}>{sending ? "Saving your answer…" : `Yes, I'm ${AGE} or older`}</PressButton>
              <PressButton size="lg" disabled={sending} onClick={() => show("no", true)}>No, I&apos;m not</PressButton>
            </div>
            {problem ? <p role="alert" className="mt-md rounded-md border border-risk-ink/30 bg-risk-wash px-sm py-xs text-control text-risk-ink">{problem}</p> : null}
            <p className="mt-lg text-body-sm text-ink-soft">If you say yes, your browser keeps a cookie with your answer for up to {AGE_COOKIE_DAYS} days. Then we ask again. We don&apos;t save your answer anywhere else.</p>
            <noscript><p className="mt-md text-control">This page needs JavaScript. Turn it on, then reload the page.</p></noscript>
          </>
        ) : view === "no" ? (
          <>
            <PressButton size="lg" onClick={() => show("asking", true)}>Go back to the question</PressButton>
            {/* Plain link: /login is a document-only entrance. */}
            {signedIn ? null : <p className="mt-lg text-control text-ink-soft">Do you use Terroir at work? <a href="/login" onClick={guarded("/login")} className="inline-flex min-h-11 items-center underline focus-ring">Sign in</a></p>}
          </>
        ) : view === "member" ? <Link href={PROFILE} onClick={guarded(PROFILE)} className={PRIMARY_LINK}>Open your profile</Link>
          : <Link href={next} onClick={guarded(next)} className={PRIMARY_LINK}>Go on</Link>}
      </div>
    </main>
  );
}
