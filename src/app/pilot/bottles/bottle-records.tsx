"use client";

import { GoneBottles } from "./gone-bottles";
import { RecordsDownload } from "./records-download";
import { SignedInOnly } from "./signed-in-only";
import { ToCollection } from "./to-collection";

const TITLE = "Your bottle histories";

/** A copy of everything that is known of the reader's own bottles, and the way to those that no other page shows. */
export function BottleRecords() {
  return (
    <SignedInOnly title={TITLE} back="/pilot/bottles">
      {(accountId, check) => (
        <>
          <h1 tabIndex={-1} className="font-serif focus-ring">{TITLE}</h1>
          <p className="mt-md text-control">Take a copy of where all your bottles have been, in one file that a spreadsheet can open. It has a line for everything that was recorded and for everything you said about their past. Bottles that are finished or no longer in your collection are in it too.</p>
          <div className="my-md"><RecordsDownload key={accountId} accountId={accountId} bottleId={null} tone="primary" /></div>
          <GoneBottles key={`gone:${accountId}`} accountId={accountId} check={check} />
          <ToCollection words="Go to your collection" />
        </>
      )}
    </SignedInOnly>
  );
}
