"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { ChangePasswordForm } from "./change-password-form";
import { SignOutPanel } from "./sign-out-panel";
import { heldAccount, useSignedInAccount } from "./use-signed-in-account";

/**
 * The signed-in person's own account. It belongs to the account the server names: another account starts the forms
 * over, and a return to this tab hides the email until it is confirmed again but keeps what is being typed.
 */
export function AccountClient() {
  const { state, session, reload } = useSignedInAccount();
  // The reason belongs to the sign-in that ended, not to a later one.
  const [endedIn, setEndedIn] = useState<{ text: string; session: number } | null>(null);
  const ended = endedIn?.session === session ? endedIn.text : null;
  // Said to whoever is here now, so it stays while the page starts over for them, and goes with the next person.
  const [said, setSaid] = useState<{ text: string; session: number } | null>(null);
  const someoneElse = said !== null && session <= said.session + 1 ? said.text : null;
  const setSomeoneElse = (text: string | null) => setSaid(text === null ? null : { text, session });
  if (endedIn !== null && state.kind === "ready") setEndedIn(null);
  const known = heldAccount(state);

  function sessionEnded(message: string) {
    setSomeoneElse(null);
    setEndedIn({ text: message, session });
    reload();
  }

  if (state.kind === "signed-out") {
    return (
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You&apos;re signed out</h2>
        <p role={ended ? "alert" : undefined} className="mt-xs text-control text-ink-soft">{ended ?? "Sign in to see your account."}</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href="/login" className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>
    );
  }

  const email = state.kind === "ready" ? state.account.email : null;
  return (
    <div className="grid gap-lg">
      {someoneElse ? <p role="alert" className="rounded-md border border-risk-ink/30 bg-risk-wash px-sm py-xs text-control text-risk-ink">{someoneElse}</p> : null}
      {/* Always here while someone may be signed in: signing out never waits for the read below, and its answer needs a place. It
          comes first, because what the read brings would push the button away from under a finger. */}
      <SignOutPanel key={session} accountKnown={known !== null} onSessionEnded={sessionEnded} onSomeoneElse={setSomeoneElse} />
      {state.kind === "loading" && known === null ? (
        <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>
      ) : state.kind === "unavailable" ? (
        <section className={CARD}>
          <p role="alert" className="text-control">We can&apos;t show which account is signed in right now. You can still sign out above.</p>
          <PressButton className="mt-md" onClick={reload}>Try again</PressButton>
          {/* A sign-in that can't be renewed can't be signed out here either, so there is always a way to start again. */}
          <p className="mt-md text-control text-ink-soft">If this keeps happening, <a href="/login" className="underline focus-ring">sign in again</a>.</p>
        </section>
      ) : (
        <section aria-labelledby="account-who" className={CARD}>
          <h2 id="account-who" className="text-control text-ink-soft">Signed in as</h2>
          <p data-testid="account-email" className="mt-xs font-serif text-subheading wrap-anywhere">
            {state.kind === "loading" ? "Checking…" : email ?? "An account without an email address"}
          </p>
          <p className="mt-xs text-control text-ink-soft">What you save on this device is recorded under this account.</p>
        </section>
      )}
      {known === null ? null : !known.hasEmail
        ? <p className={CARD}>This account has no email address, so its password can&apos;t be changed here.</p>
        : <ChangePasswordForm key={known.accountId} accountId={known.accountId} email={email} checking={state.kind === "loading"} onSignedOut={sessionEnded} onSomeoneElse={setSomeoneElse} />}
    </div>
  );
}
