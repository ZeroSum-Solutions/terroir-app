"use client";

import { useState } from "react";

import { WrittenText } from "@/components/terroir-ui/written-text";
import { MARKET_TERMS, marketQuerySchema, type MarketRead } from "@/domains/pilot/market/port";

import { Asking } from "./ask";
import { ASKED } from "./enquiry-parts";
import { ReportThis } from "./held-words";
import { Loaded } from "./market-answers";
import { AppLink, COLLECTION, MARKET, PersonName, WineHead } from "./market-parts";
import { historyWords, priceWords, stateWords } from "./market-words";
import { OwnListing } from "./own-listing";
import { Questions } from "./questions";
import { SignedInOnly } from "./signed-in-only";
import { isAny, type Doubt } from "./use-market-command";
import { useMarketRead } from "./use-market-read";

export type Listing = MarketRead<"listing">;

/** One listing, for a member who may want the bottle and for the member who sells it. */
export function OneListing({ listingId }: { listingId: string | null }) {
  if (!marketQuerySchema.safeParse({ view: "listing", id: listingId }).success || listingId === null) {
    return <div className="grid justify-items-start gap-md"><p className="text-body-lg">This address doesn’t name a listing.</p><AppLink primary href={MARKET}>See all listings</AppLink></div>;
  }
  return (
    <SignedInOnly hasFields why="Listings are for members. Sign in to see this one.">
      {(accountId, check) => <Shown key={listingId} accountId={accountId} listingId={listingId} check={check} />}
    </SignedInOnly>
  );
}

function Shown({ accountId, listingId, check }: { accountId: string; listingId: string; check: number }) {
  const found = useMarketRead({ view: "listing", id: listingId }, accountId, check), { read, isReading, problem } = found;
  // A step at the listing can close the offers on it, so the questions are read again too.
  const [steps, setSteps] = useState(0);
  // Something can have been carried out on a listing that can't be opened any more. A seller finds it among their own in any case.
  const [acted, setActed] = useState<"selling" | "buying" | null>(null);
  const after = (side: "selling" | "buying", doubt?: Doubt) => {
    if (doubt === undefined || isAny(doubt)) setActed(side);
    return read();
  };
  return (
    <Loaded of={found} elsewhere={acted === "selling" ? <><p className="text-control">Your listings show what became of it.</p><AppLink href={`${MARKET}?show=mine`}>See your listings</AppLink></>
      : acted === "buying" ? <><p className="text-control">Your questions show what became of it.</p><AppLink href={ASKED}>See all your questions</AppLink></> : <AppLink href={MARKET}>See all listings</AppLink>}
    >
      {(listing) => (
        <article className="grid gap-xl">
          <Bottle listing={listing} />
          {listing.own ? <><OwnListing accountId={accountId} listing={listing} own={listing.own} onDone={() => { setSteps((count) => count + 1); return after("selling"); }} /><Questions accountId={accountId} listing={listing} isSettled={!isReading && problem === null} check={check + steps} onDone={() => after("selling")} /></>
            : <Asking accountId={accountId} listing={listing} check={check} onDone={(doubt) => after("buying", doubt)} />}
          <Past listing={listing} />
          <section aria-labelledby="terms" className="grid justify-items-start gap-xs">
            <h2 id="terms" className="font-serif text-subheading font-bold">How a sale works</h2>
            <p className="text-control">{MARKET_TERMS.words}</p>
            {listing.own ? null : <div className="-ml-sm"><ReportThis item={{ kind: "listing", id: listingId }} accountId={accountId} /></div>}
          </section>
        </article>
      )}
    </Loaded>
  );
}

function Bottle({ listing }: { listing: Listing }) {
  const { wine, sizeMl, price, seller, note, own, state } = listing;
  return (
    <div className="grid justify-items-start gap-md">
      <WineHead wine={wine} sizeMl={sizeMl} />
      <div>
        <p className="font-serif text-heading-sm font-bold tabular-nums">{price ? priceWords(price) : "No price given"}</p>
        <p className="text-control text-ink-soft empty:hidden">{price ? `What ${own ? "you ask" : "the seller asks"}. Terroir doesn’t check it.` : state === "open" ? `${own ? "You wait" : "The seller waits"} for offers.` : null}</p>
      </div>
      {own ? null : <div><p className="text-control text-ink-soft">Offered by</p><PersonName person={seller} /><p className="text-control">{stateWords(listing)}</p></div>}
      {note === null ? null : <div><h2 className="font-serif text-subheading font-bold">{own ? "Your note" : "The seller’s note"}</h2><WrittenText text={note} className="mt-xs whitespace-pre-line wrap-anywhere text-control" /></div>}
      {wine ? <AppLink href={`/pilot/wines?${new URLSearchParams({ id: wine.wineId, ...(wine.editionId && { edition: wine.editionId }) })}`}>See the wine’s page</AppLink> : own ? <AppLink href={COLLECTION}>Go to your collection</AppLink> : null}
    </div>
  );
}

function Past({ listing: { history, own, state, seller, enquiryId, wine } }: { listing: Listing }) {
  const isOwn = own !== null;
  const readers = state === "open" && seller.state === "member" ? "Members read it like this."
    : own?.outcome === "finished" && seller.state === "member" ? "Only you and the buyer can still read this." : own?.outcome ? "Only you can still read this." : null;
  return (
    <section aria-labelledby="past">
      <h2 id="past" className="font-serif text-subheading font-bold">Where the bottle has been</h2>
      {isOwn && history.length > 0 && readers ? <p className="text-control text-ink-soft">{readers}</p> : null}
      {history.length > 0 ? (
        <ol className="mt-sm grid gap-sm">
          {history.map((entry, index) => {
            const { said, title, date, who, details } = historyWords(entry);
            return (
              // What Terroir recorded has a full edge, and what the seller says a dashed one, so they never look the same, also without colour.
              <li key={index} className={`rounded-r-md border-l-4 bg-surface px-md py-sm ${said ? "border-dashed border-edge" : "border-mark"}`}>
                <p className="text-body-sm text-ink-soft">{date} · {who}</p>
                <h3 className="text-body-lg font-semibold">{title}</h3>
                {details.map((words, line) => <WrittenText key={line} text={words} className="whitespace-pre-line wrap-anywhere text-control" />)}
              </li>
            );
          })}
        </ol>
      ) : <p className="mt-xs text-control">{isOwn ? "You show no history of this bottle." : state === "ended" ? "No history of this bottle is shown here."
        : `The seller shows no history of this bottle. There may still be something to know${state === "open" && wine !== null && enquiryId === null ? ", so ask" : ""}.`}</p>}
    </section>
  );
}
