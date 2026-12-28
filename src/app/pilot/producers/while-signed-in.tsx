"use client";

import { Fragment, useState, type ReactNode } from "react";

import { heldAccount, useSignedInAccount } from "../account/use-signed-in-account";
import { Failed } from "../safety/signed-in-only";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { useSheetsAside } from "../setup/use-sheets-aside";
import { useRetryOnReconnect } from "../shell/connection-notice";

const NOBODY = "We can’t show which account is signed in right now.";

/**
 * `SignedInOnly` for this lane. What somebody typed stays while the server doesn't answer who is signed in, hidden until it
 * names the same account again, and a sheet that is open goes aside until then, because it would take the press on "Try again".
 * It goes when somebody else signs in, and when they sign out. `check` grows each time the server has named the account.
 * `typing`: the page itself is a form, which holds a person who has typed, so they can also clear it.
 */
export function WhileSignedIn({ why, typing = false, children }: { /** What signing in gives. */ why: string; typing?: boolean; children: (accountId: string, check: number) => ReactNode }) {
  const { state, session, reload } = useSignedInAccount();
  const [held, setHeld] = useState<{ accountId: string; session: number; state: typeof state; checks: number } | null>(null);
  const [cleared, setCleared] = useState(0);
  const known = heldAccount(state)?.accountId ?? null;
  if (state.kind === "ready" && held?.state !== state) setHeld({ accountId: state.account.accountId, session, state, checks: (held?.checks ?? 0) + 1 });
  if (state.kind === "signed-out" && held !== null) setHeld(null);
  useRetryOnReconnect(state.kind === "unavailable", reload);
  const waits = state.kind === "ready" ? null : { message: state.kind === "unavailable" ? NOBODY : null };
  const content = useSheetsAside(waits);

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
  if (held === null || held.session !== session || (known !== null && known !== held.accountId)) {
    return state.kind === "unavailable" ? <Failed words={NOBODY} onRetry={reload} /> : <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  }
  return (
    <div ref={content} tabIndex={-1} className="outline-none">
      <HeldScreen held={waits} onRetry={reload} onClear={typing ? () => setCleared((count) => count + 1) : undefined}>
        <Fragment key={`${held.accountId} ${cleared}`}>{children(held.accountId, held.checks)}</Fragment>
      </HeldScreen>
    </div>
  );
}
