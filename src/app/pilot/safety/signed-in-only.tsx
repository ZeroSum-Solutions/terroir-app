"use client";

import { useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { heldAccount, useSignedInAccount } from "../account/use-signed-in-account";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import styles from "./safety.module.css";

/**
 * Shows its content for the account the server names, and hides it while that is asked again. `check` grows each time the
 * server has named the account, so that what stands below can be read again too.
 */
export function SignedInOnly({ why, children }: { /** What signing in gives. */ why: string; children: (accountId: string, check: number) => ReactNode }) {
  const { state, reload } = useSignedInAccount();
  const [checked, setChecked] = useState<{ state: typeof state; count: number }>({ state, count: 0 });
  if (state.kind === "ready" && checked.state !== state) setChecked({ state, count: checked.count + 1 });
  const known = heldAccount(state);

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
  if (state.kind === "unavailable") return <Failed words="We can’t show which account is signed in right now." onRetry={reload} />;
  if (known === null) return <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  return <HeldScreen held={state.kind === "loading" ? { message: null } : null} onRetry={reload}>{children(known.accountId, checked.count)}</HeldScreen>;
}

/** An answer about this person, so trying again would not change it. */
export const Refused = ({ words }: { words: string }) => <p role="alert" className={`${styles.problem} text-control`}>{words}</p>;

export function Failed({ words, onRetry }: { words: string; onRetry: () => void }) {
  return (
    <div className={`${CARD} grid justify-items-start gap-md`}>
      <p role="alert" className={`${styles.problem} text-control`}>{words}</p>
      <PressButton onClick={onRetry}>Try again</PressButton>
    </div>
  );
}
