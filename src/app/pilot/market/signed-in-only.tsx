"use client";

import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useSignedInAccount } from "../account/use-signed-in-account";
import { AroundSheets } from "../safety/safety-sheet";
import { Moved, usePressGuard } from "../safety/settled-press";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { ClearedMore, isInSight, PageProvider, type PageState } from "./held-words";
import { Failed, signInHere } from "./market-answers";
import { BesideLink } from "./market-parts";

const UNSURE = "We can’t show which account is signed in right now.";
/** What a sheet that is open hears of it. */
const AROUND = { no: "shown", checking: "asking", stuck: "stuck" } as const;
const SIGNED_OUT = "You’re signed out. Sign in again in another tab, then come back here.";

/**
 * Shows its content for the account that the server names, and hides it while that is asked again or can't be answered. What was
 * typed in it stays for that same person, also when their sign-in ran out and they sign in again in another tab. It goes with a
 * sign-out, and never shows for somebody else. `check` grows with every answer, so the content is read again too.
 */
export function SignedInOnly({ why, hasFields = false, children }: {
  /** What signing in gives. */ why: string; /** Something can be typed here, so it can also be cleared while the page is hidden. */ hasFields?: boolean;
  children: (accountId: string, check: number) => ReactNode;
}) {
  const { state, session, reload } = useSignedInAccount();
  const [last, setLast] = useState<{ state: typeof state; session: number; accountId: string; check: number; views: number } | null>(null);
  const [clearings, setClearings] = useState(0);
  if (state.kind === "ready" && last?.state !== state) setLast({ state, session, accountId: state.account.accountId, check: (last?.check ?? 0) + 1, views: (last?.views ?? 0) + (isInSight() ? 1 : 0) });
  const held = state.kind === "ready" ? "no" : state.kind === "loading" ? "checking" : "stuck", check = last?.check ?? 0, views = last?.views ?? 0;
  const page = useMemo<PageState>(() => ({ check, views, held }), [check, views, held]);

  // What comes back or moves up under the finger that tapped "Try again" can send something. So for a moment the page takes no tap,
  // also when it is hidden once more in that moment. The "Try again" of a hidden page always does.
  const { moved, settledPress } = usePressGuard();
  const isAsked = useRef(false);
  const askAgain = () => { isAsked.current = true; reload(); };
  useLayoutEffect(() => {
    if (held !== "no" || !isAsked.current) return;
    isAsked.current = false;
    moved();
  }, [held, moved]);

  const isOut = state.kind === "signed-out";
  if (isOut && !(hasFields && last?.session === session)) {
    if (last !== null) setLast(null);
    return (
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You’re signed out</h2>
        <p className="mt-xs text-control text-ink-soft">{why}</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href={signInHere()} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>
    );
  }
  if (last === null) {
    return state.kind === "unavailable" ? <Failed words={UNSURE} onRetry={askAgain} /> : <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  }
  return (
    <div onClickCapture={held === "no" ? settledPress : undefined} className="grid gap-md">
      <HeldScreen held={state.kind === "ready" ? null : { message: isOut ? SIGNED_OUT : state.kind === "unavailable" ? UNSURE : null }} onRetry={askAgain} onClear={hasFields ? () => setClearings(clearings + 1) : undefined}>
        <PageProvider value={page}><AroundSheets value={AROUND[held]}><Moved value={moved}><ClearedMore by={clearings}><Fragment key={last.accountId}>{children(last.accountId, last.check)}</Fragment></ClearedMore></Moved></AroundSheets></PageProvider>
      </HeldScreen>
      {isOut ? <div><BesideLink look={PRIMARY_LINK} href={signInHere()}>Sign in</BesideLink></div> : null}
    </div>
  );
}
