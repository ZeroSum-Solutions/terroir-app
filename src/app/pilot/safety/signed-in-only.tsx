"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";

import { heldAccount, useSignedInAccount } from "../account/use-signed-in-account";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { useSheetsAside } from "../setup/use-sheets-aside";
import { mayPass, type Refused } from "./safety-api";
import styles from "./safety.module.css";

/**
 * Shows its content for the account the server names, and hides it while that is asked again. `check` grows each time the
 * server has named the account, so that what stands below can be read again too. While it is `held`, nobody sees it.
 * `sheetsAside`: a sheet that stands open then goes aside, and comes back with what was typed on it.
 */
export function SignedInOnly({ why, sheetsAside = false, children }: { /** What signing in gives. */ why: string; sheetsAside?: boolean; children: (accountId: string, check: number, held: boolean) => ReactNode }) {
  const { state, session, reload } = useSignedInAccount();
  /** Who was here last. The answer that never came says nothing about them, so what they typed stays, hidden, until one does. */
  const [last, setLast] = useState<{ accountId: string; session: number } | null>(null);
  const [checked, setChecked] = useState<{ state: typeof state; count: number }>({ state, count: 0 });
  if (state.kind === "ready" && checked.state !== state) setChecked({ state, count: checked.count + 1 });
  const named = heldAccount(state)?.accountId ?? null;
  if (state.kind === "signed-out" ? last !== null : named !== null && (last?.accountId !== named || last.session !== session)) {
    setLast(named === null ? null : { accountId: named, session });
  }
  const known = named ?? (last?.session === session ? last.accountId : null);
  const words = state.kind === "unavailable" ? "We can’t show which account is signed in right now." : null;
  const held = state.kind === "ready" ? null : { message: words };
  // An open sheet would take the press on "Try again" below.
  const content = useSheetsAside(sheetsAside ? held : null);

  if (state.kind === "signed-out") {
    return (
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You’re signed out</h2>
        <p className="mt-xs text-control text-ink-soft">{why}</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href="/login" className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>
    );
  }
  if (known === null) return words ? <Failed words={words} onRetry={reload} /> : <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  const screen = <HeldScreen held={held} onRetry={reload}>{children(known, checked.count, held !== null)}</HeldScreen>;
  return sheetsAside ? <div ref={content} tabIndex={-1} className="outline-none">{screen}</div> : screen;
}

/** Stands in place of what could not be read, with the way on where there is one. */
export function NotRead({ problem: { code, words }, onRetry }: { problem: Pick<Refused, "code" | "words">; onRetry: () => void }) {
  if (mayPass(code)) return <Failed words={words} onRetry={onRetry} />;
  return (
    <div className="grid justify-items-start gap-md">
      <p role="alert" className={`${styles.problem} text-control`}>{words}</p>
      {code === "PEOPLE_NOT_JOINED" ? <Link href="/pilot/people/join" className={PRIMARY_LINK}>Join</Link> : null}
    </div>
  );
}

export function Failed({ words, onRetry }: { words: string; onRetry: () => void }) {
  return (
    <div className={`${CARD} grid justify-items-start gap-md`}>
      <p role="alert" className={`${styles.problem} text-control`}>{words}</p>
      <PressButton onClick={onRetry}>Try again</PressButton>
    </div>
  );
}
