"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { MyProfile } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { useSignedInAccount } from "../../account/use-signed-in-account";
import { HeldScreen } from "../../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../../setup/setup-api";
import { SaidLine, useMe, whileUnknown } from "../use-me";
import { JoinForm } from "./join-form";

/**
 * Joining. A visitor makes an account here. Someone signed in who has not joined, or whose joining was interrupted, gets the
 * same form without the email and password. A member sees that they are in.
 */
export function JoinClient() {
  const page = useMe();
  const [cleared, setCleared] = useState(0);
  const { state, said } = page;

  /** The page and the shell both read again, so the new workspace shows everywhere at once. */
  function joined(outcome: "joined" | "already_joined") {
    page.done(outcome === "joined" ? "You've joined Terroir." : "You had already joined, so nothing in this form was saved.", { everywhere: true });
  }
  const form = { cleared, onJoined: joined, onSomeoneElse: page.someoneElse, onSend: page.unsay };

  if (state.kind === "visitor") return (
    <div className="grid gap-lg">
      <SaidLine said={said} />
      <JoinForm account={null} {...form} />
    </div>
  );
  if (state.kind !== "signed-in") return whileUnknown(page);
  const { me } = state;
  // What was typed can be cleared only where there is a form.
  const clear = me.state === "joined" ? undefined : () => setCleared((value) => value + 1);
  return (
    <div className="grid gap-lg">
      <SaidLine said={said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain} onClear={clear}>
        {me.state === "joined" ? <Welcome profile={me.profile} arrived={said?.tone === "ok" && said.fresh} /> : (
          <div className="grid gap-lg">
            <div className="grid gap-xs text-control">
              <SignedInAs accountId={me.accountId} />
              <p>{me.marked
                ? "Joining isn't finished for this account. Pick a handle and finish here."
                : "Join with this account. Your restaurant and your access to it stay as they are."}</p>
            </div>
            <JoinForm key={me.accountId} account={me.accountId} {...form} />
          </div>
        )}
      </HeldScreen>
    </div>
  );
}

/** Whose account joins: on a shared device it may be a colleague's, and the handle and the answers stay with it. */
function SignedInAs({ accountId }: { accountId: string }) {
  const { state, reload } = useSignedInAccount();
  const line = useRef<HTMLParagraphElement>(null);
  const loading = state.kind === "loading";
  const known = state.kind === "ready" && state.account.accountId === accountId ? state.account : null;
  return (
    <div>
      <p ref={line} tabIndex={-1} aria-live="polite" className="outline-none">
        {loading ? "Checking which account is signed in…" : !known ? "We can't show which account is signed in right now."
          : known.email === null ? "You're signed in to an account without an email address." : <>Signed in as <span className="font-medium wrap-anywhere">{known.email}</span></>}
      </p>
      <div className="flex flex-wrap items-center gap-x-md gap-y-xs">
        <Link href="/pilot/account" onClick={guarded("/pilot/account")} className="inline-flex min-h-11 items-center underline focus-ring">Not you? Sign out first</Link>
        {/* It goes while the account is read, so the line above takes the focus from it. */}
        {loading || known ? null : <PressButton onClick={() => { flushSync(reload); line.current?.focus(); }}>Show the account</PressButton>}
      </div>
    </div>
  );
}

function Welcome({ profile, arrived }: { profile: MyProfile; arrived: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Only after joining on this page: the button that had the focus is gone.
  useEffect(() => { if (arrived) heading.current?.focus(); }, [arrived]);
  return (
    <section className={CARD}>
      <h2 ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none wrap-anywhere">Welcome, {profile.displayName}</h2>
      <p className="mt-xs text-control text-ink-soft wrap-anywhere">@{profile.handle}</p>
      <div className="mt-md flex flex-wrap gap-sm">
        <Link href="/pilot" onClick={guarded("/pilot")} className={PRIMARY_LINK}>Open Terroir</Link>
        <Link href="/pilot/people/me" onClick={guarded("/pilot/people/me")} className={SECONDARY_LINK}>Your profile</Link>
      </div>
    </section>
  );
}
