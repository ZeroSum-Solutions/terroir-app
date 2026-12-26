"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MyMembership } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { announcePilotSessionChange, isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { confirmAccount, confirmedAccountId, recheckAccount, sessionCount } from "@/lib/pilot/page-account";
import { confirmedAt, failedAt, heldBy, mayPass, type Confirmed } from "../setup/held-screen";
import { CARD, clearSetupStorage, PRIMARY_LINK, useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { OK_NOTICE, RISK_NOTICE } from "./form-parts";
import { NOT_READY, readMe } from "./people-api";

type Load =
  | { kind: "loading" } | { kind: "not-ready"; message: string } | { kind: "unavailable"; message: string }
  /** Asked again on each return to the tab, as `check` counts: it stays with the person it is about. */
  | { kind: "turned-off"; check: number }
  /** `session` is the session change it was read in: after another one, nothing of it is shown. */
  | { kind: "visitor"; session: number }
  | { kind: "signed-in"; me: MyMembership; confirmed: Confirmed; session: number };
type Said = {
  tone: "ok" | "risk"; text: string; takesFocus: boolean;
  /** It is for the account that is signed in here. Otherwise for someone who just was. */
  theirs: boolean;
  /** Shown also while it is not known who is here, because it was known when it was said. */
  sure: boolean;
  /** False when it was said in a hidden tab: then the next look at the page is the first one. */
  seen: boolean;
  /** Until the person who read it goes away or asks again. Only a fresh line takes the focus. */
  fresh: boolean;
};
/** Said in place of a page that went with the sign-in. It tells nothing about the person, because anyone may read it now. */
export const ENDED = { tone: "risk", takesFocus: true, fresh: true, text: "The sign-in ended before we knew if everything you sent was saved. Sign in again to see what is stored." } as const;
const looking = () => document.visibilityState !== "hidden";
/** For a refusal that arrives when it is not known who reads it, or while nobody does: true for who sent it, and for who came after. */
const NOT_SAVED = "What was last sent from this page was not saved, because the account on this device changed.";

/**
 * Who is here and where they stand: the first question of every People screen. A return to the tab asks it again. A visitor
 * stays on screen meanwhile, because nobody's data is there but what they typed. A signed-in person's page is `held` until
 * the same account is confirmed.
 */
export function useMe() {
  const session = useSessionRevision();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [again, setAgain] = useState(0);
  const [said, setSaid] = useState<Said | null>(null);
  /** `asking`: this page asks again by itself or for the person in front of it, so nobody came or went. */
  const unsure = useRef(true), asking = useRef(false);
  const hadFocus = useRef(false);

  /**
   * The next person must not read what was said to someone else. So a line goes on a real change, and waits on a return to
   * the tab until the account it is for is confirmed. One for someone who was here before goes then too, unless it was never seen.
   */
  useEffect(() => {
    const cover = (event: Event) => {
      unsure.current = true;
      const real = !isPilotVisibilityCheck(event), asked = asking.current, seen = looking();
      setSaid((last) => {
        if (real || last === null) return null;
        if (!last.seen) return { ...last, seen, sure: !last.theirs };
        if (asked) return { ...last, fresh: false };
        return last.theirs ? { ...last, sure: false, fresh: false } : null;
      });
    };
    window.addEventListener("terroir:session-changed", cover);
    return () => window.removeEventListener("terroir:session-changed", cover);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const started = sessionCount();
    void (async () => {
      const sent = await readMe(controller.signal);
      // A session change counts at once, and aborts this read only when the page draws again.
      if (controller.signal.aborted || started !== sessionCount()) return;
      if (sent.ok) {
        // Someone else than before starts the page over now, and not when a slower read finds out and they have begun to type.
        if (!confirmAccount(sent.data.accountId)) return;
        // What another account left in this tab goes before anything of this one is shown.
        clearSetupStorage(sent.data.accountId);
        unsure.current = false;
        setLoad({ kind: "signed-in", me: sent.data, confirmed: confirmedAt(session.checks), session: session.changes });
        return;
      }
      // The page has nothing of anyone's now, so nothing is said that was for one person. What was not saved is still true.
      if (sent.status === 401 || sent.code === "SETUP_ACTOR_DISABLED" || sent.code === NOT_READY) setSaid((last) => last && !last.theirs ? { ...last, text: NOT_SAVED } : null);
      if (sent.status === 401) {
        unsure.current = false;
        setLoad({ kind: "visitor", session: session.changes });
        return;
      }
      setLoad((previous) => {
        if (sent.code === "SETUP_ACTOR_DISABLED") return { kind: "turned-off", check: session.checks };
        if (sent.code === NOT_READY) return { kind: "not-ready", message: sent.message };
        // No answer keeps what was on screen, so nobody loses what they typed to a weak connection.
        if (!mayPass(sent) || (previous.kind !== "visitor" && previous.kind !== "signed-in") || previous.session !== session.changes) return { kind: "unavailable", message: sent.message };
        // A new object, so that a visitor's page reads again what it shows, and says when that fails.
        if (previous.kind === "visitor") return { ...previous };
        return previous.confirmed.checked === session.checks ? previous : { ...previous, confirmed: failedAt(session.checks, sent.message) };
      });
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, again]);

  /** Reads again and leaves the page as it is meanwhile. */
  const refresh = useCallback(() => setAgain((value) => value + 1), []);
  /** Every part of the page asks again, so one that also got no answer does not stay behind. */
  const checkAgain = useCallback(() => {
    setLoad((previous) => previous.kind === "unavailable" ? { kind: "loading" } : previous);
    // A page that only waits for the answer stays, and with it the focus.
    hadFocus.current = load.kind === "unavailable" && document.activeElement !== document.body;
    asking.current = true;
    recheckAccount();
    asking.current = false;
  }, [load.kind]);

  /**
   * Something worked for the person on screen. Pass `takesFocus` when that took away the part they were using, and
   * `everywhere` to have the shell read again too.
   */
  const done = useCallback((text: string, { takesFocus = false, everywhere = false } = {}) => {
    const sure = !unsure.current;
    if (everywhere) recheckAccount();
    setSaid({ tone: "ok", text, takesFocus, theirs: true, sure, seen: looking(), fresh: true });
  }, []);

  const unsay = useCallback(() => setSaid(null), []);

  const past = load.kind === "turned-off" ? load.check !== session.checks : "session" in load && load.session !== session.changes;
  const state: Load = past ? { kind: "loading" } : load;
  const held = state.kind === "signed-in" ? heldBy(state.confirmed, session.checks) : null;
  useRetryOnReconnect(state.kind === "unavailable" || (held !== null && held.message !== null), checkAgain);
  // The button that asked again went with its page. The next press of Tab goes on in this page, and not at the top of the shell.
  useEffect(() => {
    if (!hadFocus.current || state.kind === "loading") return;
    hadFocus.current = false;
    if (document.activeElement === document.body) document.getElementById("pilot-content")?.focus({ preventScroll: true });
  }, [state.kind]);
  return {
    state, held, refresh, checkAgain, done,
    said: said && (said.sure || (state.kind === "signed-in" && held === null)) ? said : null,
    unsay,
    /** Someone else is here now, or this person signed in elsewhere. The page starts over for them, and tells them why. */
    someoneElse: (message: string) => {
      const text = unsure.current || !looking() ? NOT_SAVED : message;
      // The whole page learns it now. The first read that names them would otherwise do that, and take the line away.
      if (confirmedAccountId() === null) recheckAccount(); else announcePilotSessionChange();
      setLoad({ kind: "loading" });
      setSaid({ tone: "risk", text, takesFocus: true, theirs: false, sure: true, seen: looking(), fresh: true });
    },
  };
}
export type Me = ReturnType<typeof useMe>;

/** It takes the focus when what the person was using is gone from the page. That also scrolls it into view. */
export function SaidLine({ said }: { said: Pick<Said, "tone" | "text" | "takesFocus" | "fresh"> | null }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (said?.takesFocus && said.fresh) line.current?.focus(); }, [said]);
  if (!said) return null;
  return <p ref={line} tabIndex={-1} role={said.tone === "ok" ? "status" : "alert"} className={`${said.tone === "ok" ? OK_NOTICE : RISK_NOTICE} outline-none`}>{said.text}</p>;
}

/** The page while it is not known who is here, or this part is not built. Null once it is known. */
export function whileUnknown({ state, said, checkAgain }: Me): ReactNode {
  // The line stays in one place while the page asks, so it is read, and keeps the focus.
  if (state.kind === "loading") return (
    <div className="grid justify-items-start gap-md">
      <SaidLine said={said} />
      <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>
    </div>
  );
  if (state.kind === "turned-off") return (
    <div className="grid gap-lg">
      <SaidLine said={said} />
      <section className={CARD}>
        <h2 className="font-serif text-subheading">This account is turned off</h2>
        <p role="alert" className="mt-xs text-control text-ink-soft">You can&apos;t join or use a profile with it. To use another account, sign out first.</p>
        <Link href="/pilot/account" onClick={guarded("/pilot/account")} className={`mt-md ${PRIMARY_LINK}`}>Sign out from Your account</Link>
      </section>
    </div>
  );
  if (state.kind === "not-ready") return (
    <div className="grid justify-items-start gap-md">
      <SaidLine said={said} />
      <p className="text-control text-ink-soft">{state.message}</p>
    </div>
  );
  if (state.kind === "unavailable") return (
    <div className="grid justify-items-start gap-md">
      <SaidLine said={said} />
      <p role="alert" className={RISK_NOTICE}>{state.message}</p>
      <PressButton onClick={checkAgain}>Try again</PressButton>
    </div>
  );
  return null;
}
