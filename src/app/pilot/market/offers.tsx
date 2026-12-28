"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { MARKET_TERMS, sellerSteps, type Enquiry, type ListingCard, type Price } from "@/domains/pilot/market/port";
import type { CostCurrency } from "@/domains/pilot/receiving/cost";

import { AskedSteps, type AskedStep } from "./asked-steps";
import { useFocusAt } from "./focus";
import { useCleared, useUnsent } from "./held-words";
import { isSame, readAmount, stillWrong, type ListingProblems } from "./listing-check";
import { Problem } from "./market-answers";
import { nameWithin, personWords, RISK_NOTICE } from "./market-parts";
import { offerWords, priceWords, samePrice, theirOfferWords } from "./market-words";
import type { Listing } from "./one-listing";
import { PriceFields, type PriceTyped } from "./price-fields";
import { useMarketCommand, type Doubt, type ReadAgain } from "./use-market-command";

type Offer = NonNullable<Enquiry["offer"]>;
/** A new offer in the place of the last one is another state too. */
const stateOf = ({ offerId, state }: Offer) => `${offerId} ${state}`;
const Terms = () => <p className="text-control">You agree to this: {MARKET_TERMS.words}</p>;

/**
 * What the two do after a yes, for the one who reads it. Terroir's part ends here: it takes no money, holds no bottle and sends nothing.
 */
export function WhatNow({ side, listing: { bottleGone, state }, wineChanged }: { side: Enquiry["side"]; listing: Pick<ListingCard, "bottleGone" | "state">; /** After the yes. */ wineChanged: boolean }) {
  const isBuyer = side === "buying", isOver = state === "ended";
  const next = [
    isOver ? null : "Settle payment and handover between the two of you, in your chat. Terroir takes no part in either.",
    isBuyer ? "When you have the bottle, add it to your collection yourself. Nothing moves it there." : null,
    isBuyer || isOver ? null : `When it’s done, say so at “Your listing”. If it falls through, ${bottleGone ? "take the listing down" : "show the listing again"} there.`,
    isBuyer || bottleGone ? null : "The bottle stays in your collection. Nothing takes it out after a sale.",
  ].filter((words) => words !== null);
  if (next.length === 0) return null;
  return (
    <div className="grid gap-xs">
      {bottleGone && !isOver ? <p role="status" className={RISK_NOTICE}>{isBuyer ? "The bottle was opened or taken out of the seller’s collection after you agreed. Ask the seller before you go on." : "You opened this bottle or took it out of your collection after you agreed. Tell the buyer."}</p> : null}
      {wineChanged && !isOver ? <p role="status" className={RISK_NOTICE}>{isBuyer ? "The seller corrected the year of this wine after you agreed. Read the listing again, and ask the seller before you go on." : "You corrected the year of this wine after you agreed. Tell the buyer."}</p> : null}
      <h3 className="text-body-lg font-semibold">What happens now</h3>
      <ol className="grid list-decimal gap-xs pl-lg text-control">{next.map((words) => <li key={words}>{words}</li>)}</ol>
    </div>
  );
}

/** Takes the reader's own offer back, waiting or accepted. An ended listing keeps its offers as they were. */
export function TakeBack({ accountId, enquiry, offer, listing, about, onStart, onDone, onTaken }: {
  accountId: string; enquiry: Enquiry; offer: Offer; /** Null when the reader can't see it, so nobody can say how it stands. */ listing: Pick<ListingCard, "state" | "bottleGone"> | null; about?: string;
  onStart?: () => void; onDone: ReadAgain; onTaken: () => void;
}) {
  const told = listing === null ? "If they haven’t ended the listing, they’re told that the sale is off."
    : `They’re told that the sale is off${listing.bottleGone ? "" : ", and can sell the bottle to somebody else"}.`;
  const steps: AskedStep[] = listing?.state === "ended" || (offer.state !== "waiting" && offer.state !== "accepted") ? [] : [{
    button: "Take it back", command: { kind: "withdraw_offer", offerId: offer.offerId }, title: `Take back your offer of ${priceWords(offer.price)}?`,
    description: offer.state === "accepted" ? `The seller said yes to it. ${told}` : "The seller can’t accept it any more. If they said yes just now, the sale is off and they’re told.",
  }];
  return <AskedSteps accountId={accountId} of={enquiry} state={stateOf(offer)} about={about && `${about}, ${priceWords(offer.price)}`} steps={steps} onStart={onStart} onDone={onDone} onTaken={onTaken} />;
}

/** `closed`: the listing stopped taking offers while the form was open. Only an open one has the form. */
export type Writing = "no" | "yes" | "closed";
type Sent = { offerId: string; price: Price; madeAt: string; isReplay: boolean };

/** The reader's offer on somebody else's listing: the way to make one, or what became of it. */
export function MyOffer({ accountId, listing, enquiry, writing, onWriting, onDone }: {
  accountId: string; listing: Listing; enquiry: Enquiry; /** Whether the form is open, and with it the one main button. */ writing: Writing; onWriting: (writing: Writing) => void; onDone: ReadAgain;
}) {
  const [isSent, setSent] = useState(false);
  // What was just sent stands here until a read brings it, also when that fails: the enquiry still holds the offer `before` it.
  const [made, setMade] = useState<{ before: string | null; sent: Sent } | null>(null);
  const known = enquiry.offer?.offerId ?? null, unread = made?.before === known ? made.sent : null;
  const offer: Offer | null = unread ? { offerId: unread.offerId, price: unread.price, madeAt: unread.madeAt, state: "waiting", settledAt: null, wineChanged: false } : enquiry.offer;
  // An offer without a clear answer. It outlives its form, until the question is read again.
  const [unclear, setUnclear] = useState<{ price: Price; seen: Enquiry } | null>(null);
  const latest = useRef(enquiry);
  useEffect(() => { latest.current = enquiry; });
  const isUnclear = unclear?.seen === enquiry;
  const title = useRef<HTMLHeadingElement>(null);
  // However the form goes, the reader goes on here.
  const [was, setWas] = useState(writing), [closings, setClosings] = useState(0);
  if (was !== writing) {
    setWas(writing);
    if (was === "yes") setClosings(closings + 1);
  }
  useFocusAt(title, closings);
  const canOffer = listing.state === "open", wasClosed = writing === "closed";
  if (offer === null && !canOffer && !wasClosed && !isUnclear) return null;
  const close = (sent: Sent | "shown" | null) => {
    onWriting("no");
    if (sent === null) return;
    setSent(true);
    setUnclear(null);
    if (sent === "shown") return;
    setMade({ before: known, sent });
    void onDone();
  };
  const onStale = (doubt: Doubt, price: Price) => {
    const { ofThis, ofEarlier } = doubt;
    setUnclear((was) => (ofThis ? { price, seen: latest.current } : ofEarlier && was ? { ...was, seen: latest.current } : null));
    return onDone(doubt);
  };
  return (
    <section aria-labelledby="offer" className="grid justify-items-start gap-sm">
      <h2 id="offer" ref={title} tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">Your offer</h2>
      <p role="status" className="text-control">
        {wasClosed ? "This listing takes no offers now, so the form was closed. " : isSent && offer?.state === "waiting" ? "Sent. " : ""}
        {/* The answer to an earlier try says nothing about what the seller did since. */}
        {offer === null ? (isUnclear ? null : "You haven’t made one.") : unread?.isReplay ? `You offered ${priceWords(unread.price)}.` : offerWords(offer, listing)}
        {isUnclear ? ` We don’t know if your offer of ${priceWords(unclear.price)} was saved.` : null}
      </p>
      {offer?.state === "accepted" ? <WhatNow side="buying" listing={listing} wineChanged={offer.wineChanged} /> : null}
      {writing === "yes" ? <OfferForm accountId={accountId} listing={listing} enquiryId={enquiry.enquiryId} latest={offer} onStale={onStale} onClose={close} /> : (
        <div className="flex flex-wrap items-start gap-sm">
          {canOffer ? <PressButton onClick={() => { setSent(false); onWriting("yes"); }}>{offer ? "Make another offer" : "Make an offer"}</PressButton> : null}
          {offer ? <TakeBack accountId={accountId} enquiry={enquiry} offer={offer} listing={listing} onStart={() => { setSent(false); if (writing === "closed") onWriting("no"); }} onDone={onDone} onTaken={() => title.current?.focus()} /> : null}
        </div>
      )}
    </section>
  );
}

const EMPTY: PriceTyped = { amount: "", currency: "" };
function OfferForm({ accountId, listing: { listingVersion, price }, enquiryId, latest, onStale, onClose }: {
  accountId: string; listing: Listing; enquiryId: string; /** The reader's offer as the page shows it. */ latest: Offer | null; /** Reads the listing and the offer again, after a no or no clear answer. */ onStale: (doubt: Doubt, price: Price) => Promise<void>;
  /** With what was sent, `shown` when the page shows it already, or null after a Cancel. */ onClose: (sent: Sent | "shown" | null) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState(EMPTY);
  const [problems, setProblems] = useState<Pick<ListingProblems, "amount" | "currency">>({});
  const [firstSeen] = useState(listingVersion);
  // `before`: the offer that the page showed before the first try that is still in doubt.
  const [tried, setTried] = useState<{ before: string | null; typed: PriceTyped; price: Price; version: number } | null>(null);
  const { send, busy, problem, doubt, isUnsure, know, forget } = useMarketCommand(accountId);
  const isTried = isSame(typed, tried?.typed ?? null), amount = typed.amount.trim();
  const held = useUnsent({ words: amount === "" ? null : `Your offer of ${amount} ${price?.currency ?? typed.currency}`.trim(), isUnsure: doubt.ofThis && isTried, busy, leave: "Send your offer or cancel it before you leave this page." });
  useCleared(() => { setTyped(EMPTY); setProblems({}); forget(); });
  const toField = (name: keyof PriceTyped) => form.current?.querySelector<HTMLElement>(`[name=${name}]`)?.focus();
  useEffect(() => { toField("amount"); }, []);

  // The seller can choose another currency meanwhile. An amount is never carried into it: 150 euros aren't 150 yen.
  const asks: CostCurrency | "" = price?.currency ?? "";
  const [asked, setAsked] = useState(asks), [wasEmptied, setEmptied] = useState(false);
  if (asked !== asks) {
    const meant = asked || typed.currency;
    setAsked(asks);
    setProblems({});
    if (asks === "") setTyped({ ...typed, currency: meant });
    else if (meant !== "" && meant !== asks && amount !== "") { setTyped(EMPTY); setEmptied(true); }
  }

  // The answer got lost, but the page shows by now what was saved. Another amount that was typed since then isn't sent, so the form stays for it.
  const isShown = tried !== null && latest !== null && latest.offerId !== tried.before && (doubt.ofThis ? samePrice(latest.price, tried.price) : doubt.ofEarlier);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it shows
  useEffect(() => { if (isShown && isTried && doubt.ofThis) onClose("shown"); else if (isShown) know(); }, [isShown]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const currency = asks || typed.currency;
    const read = amount === "" ? { problem: "Write the amount that you offer." } : currency === "" ? null : readAmount(typed.amount, currency);
    const wrong = read === null ? { currency: "Choose the currency of your offer." } : "problem" in read ? { amount: read.problem } : {};
    setProblems(wrong);
    if (read === null) return toField("currency");
    if ("problem" in read) return toField("amount");
    setTried({ before: isUnsure && tried ? tried.before : latest?.offerId ?? null, typed, price: read.price, version: listingVersion });
    const done = await send({ kind: "make_offer", enquiryId, seenVersion: listingVersion, price: read.price, terms: MARKET_TERMS.version }, (inDoubt) => onStale(inDoubt, read.price));
    if (done) onClose({ offerId: done.offerId, price: read.price, madeAt: new Date().toISOString(), isReplay: done.replayed });
  }

  return (
    <form ref={form} noValidate aria-labelledby="offer" onSubmit={(event) => void submit(event)} className="grid w-full gap-md">
      <PriceFields
        legend="What you offer" hint={latest?.state === "waiting" ? "This takes the place of the offer that waits." : "For the bottle, as this page shows it."} reads="You offer"
        fixed={price?.currency} typed={typed} problems={problems} disabled={busy} onType={(now) => { setTyped(now); setProblems(stillWrong(problems, typed, now)); }}
      />
      <Terms />
      {firstSeen !== listingVersion && (isUnsure || problem?.code !== "MARKET_LISTING_CHANGED") ? <p role="status" className="text-control font-semibold">The seller changed this listing after you started. Look at it again before you send your offer.</p> : null}
      {wasEmptied && typed.amount === "" ? <p role="status" className="text-control font-semibold">The seller asks in another currency now, so write your amount again.</p> : null}
      {problem ? <Problem problem={problem} /> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Sending…" : problem?.code === "unknown" && isTried && tried?.version === listingVersion ? "Send again" : "Send offer"}</PressButton>
        <PressButton disabled={busy} onClick={() => onClose(null)}>Cancel</PressButton>
      </div>
    </form>
  );
}

/** A buyer's latest offer, for the seller, with the yes and the no. */
export function TheirOffer({ listing, enquiry, offer, ...rest }: {
  accountId: string; listing: Listing; enquiry: Enquiry; offer: Offer; onStart: () => void; onDone: () => Promise<void>; onTaken: () => void; onRefused: (isUnsure: boolean | null) => void;
}) {
  const price = priceWords(offer.price), waits = offer.state === "waiting", from = `From ${nameWithin(enquiry.buyer)}.`;
  const canAccept = sellerSteps(listing).includes("accept");
  const steps: AskedStep[] = [
    ...(waits && canAccept ? [{
      button: "Accept", command: { kind: "accept_offer" as const, offerId: offer.offerId, terms: MARKET_TERMS.version }, title: `Accept this offer of ${price}?`,
      description: `${from} Nobody else can make an offer then, and the other offers are closed. A chat with this buyer opens.`, more: <Terms />,
    }] : []),
    ...(waits ? [{
      button: "Decline", command: { kind: "decline_offer" as const, offerId: offer.offerId }, title: `Decline this offer of ${price}?`,
      description: `${from} They’re told, and can make another offer while your listing is on show.`,
    }] : []),
  ];
  return (
    <>
      <p className="text-body-lg font-semibold">{theirOfferWords(offer)}</p>
      {offer.state === "accepted" ? <WhatNow side="selling" listing={listing} wineChanged={offer.wineChanged} /> : null}
      {waits && !canAccept && listing.state === "expired" ? <p className="text-control">List the bottle again before you accept this.</p> : null}
      <AskedSteps {...rest} of={enquiry} state={stateOf(offer)} about={personWords(enquiry.buyer)} steps={steps} />
    </>
  );
}
