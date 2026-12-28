"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { heldAccount, useSignedInAccount } from "../account/use-signed-in-account";
import styles from "../service/pilot-flow.module.css";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { AddForm } from "./add-form";
import { ADD_ADDRESS } from "./find-address";
import { dropDraft, dropDraftUnlessOf } from "./last-draft";
import { signInTo } from "./wines-api";

const FIND = "/pilot/wines";

/** The page that adds a wine nobody has added yet. */
export function AddWine() {
  return (
    <>
      <header className={styles.pageHead}>
        <h1 className="font-serif">Add a wine</h1>
        <p>It gets a page that everyone can find. The page says that a member added it, and never who.</p>
      </header>
      <div className="grid gap-lg">
        <Link href={FIND} onClick={guarded(FIND)} className="inline-flex min-h-11 items-center justify-self-start text-control font-medium underline underline-offset-2 focus-ring">Back to finding wines</Link>
        <SignedIn />
      </div>
    </>
  );
}

/** The form is for the account that the server names, and hidden while that is asked again. Somebody else starts with an empty one. */
function SignedIn() {
  const { state, session, reload } = useSignedInAccount();
  /** Who was here last. An answer that never came says nothing about them, so what they typed stays, hidden, until one does. */
  const [last, setLast] = useState<{ accountId: string; session: number } | null>(null);
  const named = heldAccount(state)?.accountId ?? null;
  if (state.kind === "signed-out" ? last !== null : named !== null && (last?.accountId !== named || last.session !== session)) {
    setLast(named === null ? null : { accountId: named, session });
  }
  // An answer that never came says nothing about them here either.
  const isOut = state.kind === "signed-out";
  useEffect(() => { if (isOut || named !== null) dropDraftUnlessOf(named); }, [isOut, named]);
  /** Drops what was typed, which would otherwise stop somebody from leaving. */
  const [cleared, setCleared] = useState(0);

  if (state.kind === "signed-out") return (
    <section className={CARD}>
      <h2 className="font-serif text-subheading">Sign in to add a wine</h2>
      <p className="mt-xs text-control text-ink-soft">Members add the wines here. You can find and read them without signing in.</p>
      {/* Plain link: /login is a document-only entrance. */}
      <a href={signInTo(ADD_ADDRESS)} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
    </section>
  );
  const accountId = named ?? (last?.session === session ? last.accountId : null);
  const failure = state.kind === "unavailable" ? "We can’t tell who is signed in right now." : null;
  if (accountId === null) return failure ? (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className="text-control text-risk-ink">{failure}</p>
      <PressButton onClick={reload}>Try again</PressButton>
    </div>
  ) : <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  return (
    <HeldScreen held={state.kind === "ready" ? null : { message: failure }} onRetry={reload} onClear={() => { dropDraft(); setCleared((value) => value + 1); }}>
      <AddForm key={`${accountId} ${session} ${cleared}`} accountId={accountId} page={ADD_ADDRESS} onSomeoneElse={reload} />
    </HeldScreen>
  );
}
