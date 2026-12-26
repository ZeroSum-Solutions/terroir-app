"use client";

import Link from "next/link";
import { useRef } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { useSignedInAccount } from "../account/use-signed-in-account";

/** The email of the account that a page is about. `known` is null while it is read, and when that fails or names someone else. */
export function useWhose(accountId: string) {
  const { state, reload } = useSignedInAccount();
  return { loading: state.kind === "loading", known: state.kind === "ready" && state.account.accountId === accountId ? state.account : null, reload };
}

/** Whose account a form is about: on a shared device it may be a colleague's. */
export function SignedInAs({ loading, known, reload }: ReturnType<typeof useWhose>) {
  const line = useRef<HTMLParagraphElement>(null);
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
