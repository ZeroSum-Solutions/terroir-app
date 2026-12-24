"use client";

import Link from "next/link";
import { guarded } from "@/lib/pilot/guarded-link";
import { PressButton } from "@/components/terroir-ui/press-button";
import { BOUNDARY_LINK_PRIMARY } from "../boundaries/recovery-shell";

export type CollectionBlock = "signed-out" | "denied" | "unavailable";

const WORDS: Record<CollectionBlock, { heading: string; body: string }> = {
  "signed-out": { heading: "Sign in to open your collection", body: "Your private collection is only shown to you." },
  denied: { heading: "You can’t open this collection", body: "This account doesn’t have a private collection here, or its access has changed." },
  unavailable: { heading: "Your collection didn’t load", body: "Nothing was changed. Check your connection, then try again." },
};

/** Shown in place of the collection while it loads or when it can't be opened. */
export function CollectionGate({ block, retained, refresh }: { block: CollectionBlock | null; retained: boolean; refresh: () => void }) {
  const words = block ? WORDS[block] : null;
  return (
    <section className="mx-auto grid w-full max-w-(--container-prose) gap-md rounded-card border border-rule bg-surface p-lg shadow-card">
      <div role="status" aria-atomic="true">
        {words ? (
          <>
            <h1 className="font-serif text-heading">{words.heading}</h1>
            <p className="mt-sm text-body text-grey">{words.body}</p>
          </>
        ) : (
          <p>Loading your private collection…</p>
        )}
      </div>
      {retained ? <p>An unconfirmed change from your previous session is kept on this device. Sign back in to the same account to confirm it.</p> : null}
      {block ? (
        <div className="flex flex-wrap items-center gap-md">
          {block === "denied" ? <Link className={BOUNDARY_LINK_PRIMARY} href="/pilot" onClick={guarded("/pilot")}>Go to your home page</Link> : null}
          {block === "signed-out"
            ? <a className={BOUNDARY_LINK_PRIMARY} href="/login">Sign in</a>
            : <PressButton onClick={refresh}>Try again</PressButton>}
        </div>
      ) : null}
    </section>
  );
}
