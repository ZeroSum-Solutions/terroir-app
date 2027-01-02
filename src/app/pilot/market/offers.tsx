"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { MARKET_TERMS, sellerSteps, type Enquiry, type ListingCard, type Price } from "@/domains/pilot/market/port";
import type { CostCurrency } from "@/domains/pilot/receiving/cost";

import { AskedSteps, type AskedStep } from "./asked-steps";
import { useFocusAt } from "./focus";
import { LeftOver, useCleared, useUnsent } from "./held-words";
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
/** Whether it takes questions, offers and a yes. Not while a moderator hides the wine's page: then nobody can see which wine it is. */
export const takesOffers = ({ state, wine }: Pick<ListingCard, "state" | "wine">) => state === "open" && wine !== null;
const Terms = () => <p className="text-control">You agree to this: {MARKET_TERMS.words}</p>;

/**
 * What the two do after a yes, for the one who reads it. Terroir's part ends here: it takes no money, holds no bottle and sends nothing.
 */
export function WhatNow({ side, listing: { bottleGone, state }, wineChanged }: { side: Enquiry["side"]; listing: Pick<ListingCard, "bottleGone" | "state">; /** After the yes. */ wineChanged: boolean }) {
  const isBuyer = side === "buying", isOver = state === "ended";
  const next = [
    isOver ? null : "Settle payment and handover between the two of you, in your chat. Terroir takes no part in either.",
    isBuyer ? "When you have the bottle, add it to your collection yourself. Nothing moves it there." : null,
    isBuyer || isOver ? null : `When it’s done, say so at “Your listing”. If it falls through, ${bottleGone ? "take the listing down there" : "show the listing again there, or take it down"}.`,
    isBuyer || bottleGone ? null : // An ended listing no longer follows its bottle, so these words are true before and after it is taken out.
      isOver ? "Ending the listing took nothing out of your collection. If the bottle is still there and sealed, you can take it out on its page." : "The bottle stays in your collection until you take it out. Do that after you’ve said that the sale is done.",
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
  const then = `${listing === null ? "If they haven’t ended the listing, the sale is off then" : `The sale is off then${listing.bottleGone ? "" : ", and they can sell the bottle to somebody else"}`}. ${listing === null ? "They may get no notice of it" : "They get a notice that you took it back, but not why"}, so write to them yourself.`;
  const steps: AskedStep[] = listing?.state === "ended" || (offer.state !== "waiting" && offer.state !== "accepted") ? [] : [{
    button: "Take it back", command: { kind: "withdraw_offer", offerId: offer.offerId }, title: `Take back your offer of ${priceWords(offer.price)}?`,
    description: offer.state === "accepted" ? `The seller said yes to it. ${then}` : "The seller can’t accept it any more. If they said yes just now, the sale is off.",
  }];
  return <AskedSteps accountId={accountId} of={enquiry} state={stateOf(offer)} about={about && `${about}, ${priceWords(offer.price)}`} steps={steps} onStart={onStart} onDone={onDone} onTaken={onTaken} />;
}

/** `closed`: the listing stopped taking offers while the form was open. Only an open one has the form. */
export type Writing = "no" | "yes" | "closed";
export const EMPTY: PriceTyped = { amount: "", currency: "" };
/** What was sent last. `before`: the offer that the page showed before the first try that is still in doubt. */
type Tried = { before: string | null; typed: PriceTyped; price: Price; version: number };
type Sent = { offerId: string; price: Price; madeAt: string; isReplay: boolean };

/** The reader's offer on somebody else's listing: the way to make one, or what became of it. */
export function MyOffer({ accountId, listing, enquiry, writing, onWriting, typed, onType, onDone }: {
  accountId: string; listing: Listing; enquiry: Enquiry; /** Whether the form is open, and with it the one main button. */ writing: Writing; onWriting: (writing: Writing) => void;
  /** What is typed in the form. It outlives the form when the listing closes that. */ typed: PriceTyped; onType: (typed: PriceTyped) => void; onDone: ReadAgain;
}) {
  const [isSent, setSent] = useState(false);
  // What was just sent stands here until a read brings it, also when that fails: the enquiry still holds the offer `before` it.
  // The answer to an earlier try can be about an offer that another one replaced since, so that stands only until anything is read.
  const [made, setMade] = useState<{ before: string | null; seen: Enquiry; sent: Sent } | null>(null);
  const known = enquiry.offer?.offerId ?? null, unread = made?.before === known && (!made.sent.isReplay || made.seen === enquiry) ? made.sent : null;
  const offer: Offer | null = unread ? { offerId: unread.offerId, price: unread.price, madeAt: unread.madeAt, state: "waiting", settledAt: null, wineChanged: false } : enquiry.offer;
  // An offer without a clear answer. It outlives its form, until the question is read again.
  const [unclear, setUnclear] = useState<{ price: Price; seen: Enquiry } | null>(null);
  const latest = useRef(enquiry);
  useEffect(() => { latest.current = enquiry; });
  const [tried, setTried] = useState<Tried | null>(null), [isSending, setSending] = useState(false);
  const isTried = isSame(typed, tried?.typed ?? null), amount = typed.amount.trim();
  const isThere = (price: Price) => tried !== null && enquiry.offer !== null && enquiry.offer.offerId !== tried.before && samePrice(enquiry.offer.price, price);
  const isUnclear = unclear?.seen === enquiry && !isThere(unclear.price);
  // It was saved after all, and its form is gone.
  const isSaved = writing !== "yes" && !isSending && tried !== null && isTried && amount !== "" && isThere(tried.price);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it shows
  useEffect(() => { if (isSaved) onType(EMPTY); }, [isSaved]);
  const title = useRef<HTMLHeadingElement>(null);
  // However the form goes, the reader goes on here.
  const [was, setWas] = useState(writing), [closings, setClosings] = useState(0);
  if (was !== writing) {
    setWas(writing);
    if (was === "yes") setClosings(closings + 1);
  }
  useFocusAt(title, closings);
  const canOffer = takesOffers(listing), wasClosed = writing === "closed";
  if (offer === null && !canOffer && !wasClosed && !isUnclear && amount === "") return null;
  const close = (sent: Sent | "shown" | null) => {
    onWriting("no");
    onType(EMPTY);
    if (sent === null) return;
    setSent(true);
    setUnclear(null);
    if (sent === "shown") return;
    setMade({ before: known, seen: latest.current, sent });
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
      {writing === "yes" ? <OfferForm accountId={accountId} listing={listing} enquiryId={enquiry.enquiryId} latest={offer} typed={typed} onType={onType} tried={tried} onTry={setTried} onSending={setSending} onStale={onStale} onClose={close} /> : (
        <>
        {amount === "" || isSaved || (isUnclear && isTried) ? null : (
          <LeftOver says={isSending ? "We don’t know yet if this was saved:" : "What you typed wasn’t saved:"} words={wordsOf(typed)} isUnsure={isSending} onDrop={() => { onType(EMPTY); title.current?.focus(); }} />
        )}
        <div className="flex flex-wrap items-start gap-sm">
          {/* Not while one is on its way: its answer would clear what is typed in the new form. */}
          {canOffer && !isSending ? <PressButton onClick={() => { setSent(false); onWriting("yes"); }}>{offer ? "Make another offer" : "Make an offer"}</PressButton> : null}
          {offer ? <TakeBack accountId={accountId} enquiry={enquiry} offer={offer} listing={listing} onStart={() => { setSent(false); if (writing === "closed") onWriting("no"); }} onDone={onDone} onTaken={() => title.current?.focus()} /> : null}
        </div>
        </>
      )}
    </section>
  );
}

const wordsOf = ({ amount, currency }: PriceTyped) => `Your offer of ${amount.trim()} ${currency}`.trim();
function OfferForm({ accountId, listing: { listingVersion, price }, enquiryId, latest, typed: kept, onType: setTyped, tried, onTry, onSending, onStale, onClose }: {
  accountId: string; listing: Listing; enquiryId: string; /** The reader's offer as the page shows it. */ latest: Offer | null; /** As it was typed last, also in another currency. */ typed: PriceTyped; onType: (typed: PriceTyped) => void;
  tried: Tried | null; onTry: (tried: Tried) => void; onSending: (isSending: boolean) => void; /** Reads the listing and the offer again, after a no or no clear answer. */ onStale: (doubt: Doubt, price: Price) => Promise<void>;
  /** With what was sent, `shown` when the page shows it already, or null after a Cancel. */ onClose: (sent: Sent | "shown" | null) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [problems, setProblems] = useState<Pick<ListingProblems, "amount" | "currency">>({});
  // The version that the buyer offers on. A newer one takes its place only when they say that they looked at it.
  const [seen, setSeen] = useState(listingVersion);
  const { send, busy, problem, doubt, isUnsure, know, forget } = useMarketCommand(accountId);
  // The seller can choose another currency meanwhile. An amount is never carried into it: 150 euros aren't 150 yen.
  const asks: CostCurrency | "" = price?.currency ?? "", hasAmount = kept.amount.trim() !== "";
  const isOtherCurrency = asks !== "" && kept.currency !== "" && kept.currency !== asks && hasAmount, typed = isOtherCurrency ? EMPTY : kept;
  // One that was typed before there was a currency is read in the first one that the seller asks in, and stays in it.
  const isInNone = asks !== "" && kept.currency === "" && hasAmount;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it is so
  useEffect(() => { if (isInNone) setTyped({ ...kept, currency: asks }); }, [isInNone]);
  const [asked, setAsked] = useState(asks);
  if (asked !== asks) {
    setAsked(asks);
    setProblems({});
  }
  const isTried = isSame(typed, tried?.typed ?? null), amount = typed.amount.trim();
  // The same try once more, exactly as it was sent: its key gives the first answer, or a no when the listing changed since.
  const again = doubt.ofThis && isTried ? tried : null, isNews = again === null && seen !== listingVersion;
  const held = useUnsent({ words: amount === "" ? null : wordsOf(typed), isUnsure: doubt.ofThis && isTried, busy, leave: "Send your offer or cancel it before you leave this page." });
  useCleared(() => { setTyped(EMPTY); setProblems({}); forget(); });
  const toField = (name: keyof PriceTyped) => form.current?.querySelector<HTMLElement>(`[name=${name}]`)?.focus();
  useEffect(() => { toField("amount"); }, []);

  // The answer got lost, but the page shows by now what was saved. Another amount that was typed since then isn't sent, so the form stays for it.
  // It doesn't stay for the saved one, also when that is out of sight because of its currency.
  const isShown = tried !== null && latest !== null && latest.offerId !== tried.before && (doubt.ofThis ? samePrice(latest.price, tried.price) : doubt.ofEarlier);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it shows
  useEffect(() => { if (isShown && doubt.ofThis && isSame(kept, tried.typed)) onClose("shown"); else if (isShown) know(); }, [isShown]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isNews) {
      if (!isUnsure) forget();
      return setSeen(listingVersion);
    }
    const currency = asks || typed.currency;
    const read = amount === "" ? { problem: "Write the amount that you offer." } : currency === "" ? null : readAmount(typed.amount, currency);
    const wrong = read === null ? { currency: "Choose the currency of your offer." } : "problem" in read ? { amount: read.problem } : {};
    setProblems(wrong);
    if (read === null) return toField("currency");
    if ("problem" in read) return toField("amount");
    const { price: offered, version } = again ?? { price: read.price, version: seen };
    onTry({ before: isUnsure && tried ? tried.before : latest?.offerId ?? null, typed, price: offered, version });
    onSending(true);
    const done = await send({ kind: "make_offer", enquiryId, seenVersion: version, price: offered, terms: MARKET_TERMS.version }, (inDoubt) => onStale(inDoubt, offered));
    onSending(false);
    if (done) onClose({ offerId: done.offerId, price: offered, madeAt: new Date().toISOString(), isReplay: done.replayed });
  }

  return (
    <form ref={form} noValidate aria-labelledby="offer" onSubmit={(event) => void submit(event)} className="grid w-full gap-md">
      <PriceFields
        legend="What you offer" hint={latest?.state === "waiting" ? "This takes the place of the offer that waits." : "For the bottle, as this page shows it."} reads="You offer"
        fixed={price?.currency} typed={typed} problems={problems} disabled={busy} onType={(now) => { setTyped({ ...now, currency: asks || now.currency }); setProblems(stillWrong(problems, typed, now)); }}
      />
      <Terms />
      {seen !== listingVersion && (isUnsure || problem?.code !== "MARKET_LISTING_CHANGED") ? <p role="status" className="text-control font-semibold">The seller changed this listing after you started. Look at it again before you send your offer.</p> : null}
      {isOtherCurrency ? <p role="status" className="text-control font-semibold">The seller asks in another currency now, so write your amount again.</p> : null}
      {problem ? <Problem problem={problem} /> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Sending…" : isNews ? "I’ve looked at it again" : again && problem?.code === "unknown" ? "Send again" : "Send offer"}</PressButton>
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
  const canAccept = sellerSteps(listing).includes("accept") && listing.wine !== null;
  const steps: AskedStep[] = [
    ...(waits && canAccept ? [{
      button: "Accept", command: { kind: "accept_offer" as const, offerId: offer.offerId, terms: MARKET_TERMS.version }, title: `Accept this offer of ${price}?`,
      description: `${from} Nobody else can make an offer then, and the other offers are closed. A chat with this buyer opens.`, more: <Terms />,
    }] : []),
    ...(waits ? [{
      button: "Decline", command: { kind: "decline_offer" as const, offerId: offer.offerId }, title: `Decline this offer of ${price}?`,
      description: `${from} They see that at their question, and can make another offer while your listing is on show.`,
    }] : []),
  ];
  return (
    <>
      <p className="text-body-lg font-semibold">{theirOfferWords(offer)}</p>
      {offer.state === "accepted" ? <WhatNow side="selling" listing={listing} wineChanged={offer.wineChanged} /> : null}
      {waits && !canAccept && listing.state === "expired" ? <p className="text-control">You can accept this only once the bottle is on show again.</p> : null}
      {waits && listing.wine === null && listing.state === "open" ? <p className="text-control">You can’t accept this while the wine’s page can’t be shown.</p> : null}
      <AskedSteps {...rest} of={enquiry} state={stateOf(offer)} about={personWords(enquiry.buyer)} steps={steps} />
    </>
  );
}
