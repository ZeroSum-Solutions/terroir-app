"use client";

import { useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { heldAccount, useSignedInAccount } from "../account/use-signed-in-account";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";

/** Shows its content for the account that the server names, and hides it while that is asked again. `check` grows with every answer, so the content is read again too. */
export function SignedInOnly({ back, children }: { /** This page, for after signing in. */ back: string; children: (accountId: string, check: number) => ReactNode }) {
  const { state, reload } = useSignedInAccount();
  const [checked, setChecked] = useState<{ state: typeof state; count: number }>({ state, count: 0 });
  if (state.kind === "ready" && checked.state !== state) setChecked({ state, count: checked.count + 1 });
  const known = heldAccount(state);

  if (state.kind === "signed-out") {
    return (
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You’re signed out</h2>
        <p className="mt-xs text-control text-ink-soft">Only you can see your bottles. Sign in to see this one.</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href={`/login?next=${encodeURIComponent(back)}`} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>
    );
  }
  if (state.kind === "unavailable") return <Failed words="We can’t show which account is signed in right now." onRetry={reload} />;
  if (known === null) return <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  return <HeldScreen held={state.kind === "loading" ? { message: null } : null} onRetry={reload}>{children(known.accountId, checked.count)}</HeldScreen>;
}

export function Failed({ words, onRetry }: { words: string; onRetry: () => void }) {
  return (
    <div className="grid justify-items-start gap-sm rounded-card bg-risk-wash p-md">
      <p role="alert" className="text-control text-risk-ink">{words}</p>
      <PressButton onClick={onRetry}>Try again</PressButton>
    </div>
  );
}
