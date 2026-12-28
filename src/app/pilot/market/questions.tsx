"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Enquiry } from "@/domains/pilot/market/port";

import { ChatLink, ChatOrWait, Said } from "./enquiry-parts";
import { focusIsFree, useFocusAt } from "./focus";
import { ReportThis, usePage, useStaysUntil } from "./held-words";
import { ListingRow, PagedRows } from "./market-lists";
import { Problem } from "./market-answers";
import { AppLink, listingPage, MARKET, PersonName, personWords, RISK_NOTICE } from "./market-parts";
import { dayWords, offerWords, stateWords } from "./market-words";
import { TakeBack, TheirOffer } from "./offers";
import type { Listing } from "./one-listing";
import { SignedInOnly } from "./signed-in-only";
import { useMarketCommand } from "./use-market-command";
import { useMarketPages } from "./use-market-pages";

/** What members asked about one listing, for its seller. */
export function Questions({ accountId, listing, isSettled, check, onDone }: {
  accountId: string; listing: Listing; /** The listing is as the last read gave it, and none is on its way. */ isSettled: boolean; check: number; /** Reads the listing again. */ onDone: () => Promise<void>;
}) {
  const list = useMarketPages({ view: "enquiries", side: "selling", listingId: listing.listingId }, accountId, check);
  const both = async () => { await Promise.all([list.read("all"), onDone()]); };
  // The two are read apart, so they are compared only when both are new.
  // A moderator can hide the question, and the buyer their name, while the offer in it stays accepted.
  const lacksAccepted = listing.state === "agreed" && isSettled && list.task === null && list.problem === null && list.held?.next === null && !list.held.rows.some(({ offer }) => offer?.state === "accepted");
  // A no can come with the end of its row: the buyer left, or blocked the seller. It stays until the person comes back to the page.
  const page = usePage(), staysUntil = useStaysUntil();
  const [refused, setRefused] = useState<{ enquiryId: string; isUnsure: boolean; until: number } | null>(null);
  // With more to come it may only have moved to the next page.
  const isGone = refused !== null && page.check <= refused.until && list.held?.next === null && !list.held.rows.some(({ enquiryId }) => enquiryId === refused.enquiryId);
  return (
    <section aria-labelledby="questions" className="grid gap-sm">
      <h2 id="questions" className="font-serif text-subheading font-bold">Questions about it</h2>
      {isGone ? <Gone isUnsure={refused.isUnsure} /> : null}
      <PagedRows isPart list={list} rowKey={({ enquiryId }) => enquiryId} older="Show earlier questions" empty={<p className="text-control">There are no questions to show.</p>}>
        {(enquiry) => (
          <Question
            accountId={accountId} listing={listing} enquiry={enquiry} onDone={both}
            onStart={() => setRefused(null)} onRefused={(isUnsure) => {
              if (isUnsure !== null) setRefused({ enquiryId: enquiry.enquiryId, isUnsure, until: staysUntil() });
              else setRefused((last) => (last?.enquiryId === enquiry.enquiryId ? null : last));
            }}
          />
        )}
      </PagedRows>
      {lacksAccepted ? (
        <div className="grid justify-items-start gap-sm">
          <p className="text-control">The question of the buyer whose offer you accepted can’t be shown now. Your chat with them is in your inbox.</p>
          <AppLink href="/pilot/inbox">Open your inbox</AppLink>
        </div>
      ) : null}
    </section>
  );
}

/** What is left of a question that went while the seller answered it, or its offer. */
function Gone({ isUnsure }: { isUnsure: boolean }) {
  const words = useRef<HTMLParagraphElement>(null);
  useFocusAt(words, 1);
  return <p ref={words} role="alert" tabIndex={-1} className={`${RISK_NOTICE} focus-ring`}>That question can’t be shown any more. {isUnsure ? "We don’t know if your answer was saved." : "Nothing was saved."}</p>;
}

function Question({ accountId, listing, enquiry, ...rest }: {
  accountId: string; listing: Listing; enquiry: Enquiry; onStart: () => void; onDone: () => Promise<void>; onRefused: (isUnsure: boolean | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className="grid justify-items-start gap-xs">
      <PersonName person={enquiry.buyer} />
      <Said enquiry={enquiry} />
      {enquiry.offer ? <TheirOffer accountId={accountId} listing={listing} enquiry={enquiry} offer={enquiry.offer} {...rest} onTaken={() => box.current?.closest("li")?.focus()} /> : null}
      <Answer accountId={accountId} enquiry={enquiry} {...rest} />
      <div className="-ml-sm"><ReportThis item={{ kind: "listing_enquiry", id: enquiry.enquiryId }} accountId={accountId} /></div>
    </div>
  );
}

/** The seller's yes to a chat with this buyer. It says nothing by itself, so the way to the chat takes its place. */
function Answer({ accountId, enquiry, onStart, onDone, onRefused }: {
  accountId: string; enquiry: Enquiry; onStart: () => void; /** Reads the question again. */ onDone: () => Promise<void>; onRefused: (isUnsure: boolean | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const { send, busy, problem, know } = useMarketCommand(accountId);
  useEffect(() => { if (opened !== null && focusIsFree(null)) box.current?.querySelector("a")?.focus(); }, [opened]);
  const chatId = enquiry.chatId ?? opened, about = personWords(enquiry.buyer);

  // The page shows the chat, so what was said about opening it is settled, also for when the question goes later.
  const isSettled = chatId !== null && problem !== null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it shows
  useEffect(() => { if (isSettled) { know(); onRefused(null); } }, [isSettled]);

  async function answer() {
    onStart();
    const done = await send({ kind: "answer_enquiry", enquiryId: enquiry.enquiryId }, onDone, onRefused);
    if (done) setOpened(done.chatId);
  }

  return (
    <div ref={box} className="grid justify-items-start gap-xs">
      <p role="status" className="text-control empty:hidden">{opened === null ? null : "Your answer goes in your chat with them, unless one of you left it."}</p>
      {chatId === null ? (
        <>
          {problem ? <Problem problem={problem} /> : null}
          <PressButton busy={busy} aria-label={`Answer in a chat, ${about}`} onClick={() => void answer()}>Answer in a chat</PressButton>
        </>
      ) : <ChatLink chatId={chatId} about={about} />}
    </div>
  );
}

/** Names a row for those who go from button to button. */
const aboutOf = ({ listing, askedAt }: Enquiry) => listing?.wine?.name ?? `asked on ${dayWords(askedAt)}`;

/** Everything the reader asked, the newest first, also about listings that they can't see any more. */
export function MyQuestions() {
  return (
    <SignedInOnly why="Sign in to see what you asked.">
      {(accountId, check) => <Mine accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}
function Mine({ accountId, check }: { accountId: string; check: number }) {
  const list = useMarketPages({ view: "enquiries", side: "buying" }, accountId, check);
  return (
    <PagedRows list={list} rowKey={({ enquiryId }) => enquiryId} older="Show earlier questions" empty={(
      <div className="grid justify-items-start gap-md"><p className="text-body-lg">You haven’t asked about a listing yet.</p><AppLink primary href={MARKET}>See all listings</AppLink></div>
    )}>
      {(enquiry) => (
        <div className="grid justify-items-start gap-sm">
          {enquiry.listing ? <div className="w-full"><ListingRow listing={enquiry.listing}><p>{stateWords(enquiry.listing)}</p></ListingRow></div>
            // Its page asks for a missing age answer, or says that it isn't there.
            : <><p className="text-body-lg">You can’t see this listing now.</p><AppLink href={listingPage(enquiry.listingId)} label={`Look it up, ${aboutOf(enquiry)}`}>Look it up</AppLink></>}
          {enquiry.hidden ? <>
            <p className="text-control">A moderator hid your question, so nobody can read it.</p>
            <div className="flex flex-wrap gap-sm"><AppLink href="/pilot/safety">See the decision</AppLink>{enquiry.chatId ? <ChatLink chatId={enquiry.chatId} about={aboutOf(enquiry)} /> : null}</div>
          </> : <><Said enquiry={enquiry} /><ChatOrWait chatId={enquiry.chatId} about={aboutOf(enquiry)} /></>}
          {enquiry.offer ? <OfferLine accountId={accountId} enquiry={enquiry} offer={enquiry.offer} onDone={() => list.read("all")} /> : null}
        </div>
      )}
    </PagedRows>
  );
}

/** The offer stays here also when its listing can't be opened, so that it can always be taken back. */
function OfferLine({ accountId, enquiry, offer, onDone }: { accountId: string; enquiry: Enquiry; offer: NonNullable<Enquiry["offer"]>; onDone: () => Promise<void> }) {
  const words = useRef<HTMLParagraphElement>(null);
  const isAnotherYear = offer.wineChanged && offer.state === "accepted" && enquiry.listing?.state !== "ended";
  return (
    <>
      <p ref={words} tabIndex={-1} className="text-control focus-ring">{offerWords(offer, enquiry.listing)}{isAnotherYear ? " After that they corrected the year of the wine." : null}</p>
      <TakeBack accountId={accountId} enquiry={enquiry} offer={offer} listing={enquiry.listing} about={aboutOf(enquiry)} onDone={onDone} onTaken={() => words.current?.focus()} />
    </>
  );
}
