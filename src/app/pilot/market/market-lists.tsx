"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { sellerSteps } from "@/domains/pilot/market/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { CHOOSE } from "./choose-bottle";
import { focusIsFree, useFocusKept } from "./focus";
import { ListingSteps } from "./listing-steps";
import { NotRead } from "./market-answers";
import { AppLink, listingPage, personWords, WineHead } from "./market-parts";
import { dayWords, ownStateWords, priceWords } from "./market-words";
import { SignedInOnly } from "./signed-in-only";
import { useMarketPages, type MarketPages, type PagedQuery, type RowOf } from "./use-market-pages";

type Card = RowOf<{ view: "browse" }>;

/** Rows, the way to earlier ones, and what to do when they can't be loaded. */
export function PagedRows<Row>({ list: { held, task, problem, read }, isPart, rowKey, older, empty, children }: {
  list: MarketPages<Row>; /** The page has more on it than these. */ isPart?: boolean; rowKey: (row: Row) => string; /** The words of the button that reads further. */ older: string; empty: ReactNode; children: (row: Row) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null), items = useRef<HTMLUListElement>(null), button = useRef<HTMLButtonElement>(null), trouble = useRef<HTMLDivElement>(null);
  const [from, setFrom] = useState<number | null>(null);
  // The button that was pressed may be gone. So the reader goes on at the first row it brought, or at the way on when none came, unless they went on to something else.
  // Nothing takes the focus while an account check hides the page, so that waits until the page shows.
  useEffect(() => {
    if (from === null || task !== null || box.current?.closest("[hidden]")) return;
    const place = trouble.current?.querySelector<HTMLElement>("button, a") ?? items.current?.children[from] as HTMLElement | undefined ?? box.current;
    if (place && focusIsFree(button.current, place)) place.focus({ preventScroll: true });
    queueMicrotask(() => setFrom(null));
  });
  useFocusKept(box);

  const again = (kind: "all" | "more") => { setFrom(kind === "more" ? held?.rows.length ?? 0 : 0); void read(kind); };
  const notRead = problem ? <div ref={trouble}><NotRead problem={problem.refused} isOld={problem.task === "all" && held !== null} isPart={isPart} onRetry={() => again(problem.task)} /></div> : null;
  return (
    <div ref={box} tabIndex={-1} className="grid gap-md focus-ring">
      {/* Above the rows when they may be old, and where they end when the next ones didn't come. */}
      {problem?.task === "all" ? notRead : null}
      {held === null ? problem ? null : <p role="status" className="text-control text-ink-soft">Loading…</p> : held.rows.length > 0 ? (
        <ul ref={items}>{held.rows.map((row) => <li key={rowKey(row)} tabIndex={-1} className="border-t border-rule py-md focus-ring">{children(row)}</li>)}</ul>
      ) : empty}
      {problem?.task === "more" ? notRead
        : !problem && held !== null && held.next !== null ? <div><PressButton ref={button} busy={task === "more"} onClick={() => again("more")}>{older}</PressButton></div> : null}
    </div>
  );
}

/** Who offers it, and since when. */
export const Offered = ({ listing: { seller, listedAt } }: { listing: Card }) => <p><bdi className="wrap-anywhere">{personWords(seller)}</bdi>, since {dayWords(listedAt)}</p>;

/** One listing as a row that opens it. */
export function ListingRow({ listing, heading, children }: { listing: Card; heading?: "h2" | "h3"; children: ReactNode }) {
  const href = listingPage(listing.listingId);
  return (
    <Link href={href} onClick={guarded(href)} className="grid items-baseline gap-x-md gap-y-xs rounded-md focus-ring sm:grid-cols-[minmax(0,1fr)_auto]">
      <WineHead wine={listing.wine} sizeMl={listing.sizeMl} heading={heading} />
      <p className="text-body-lg font-semibold tabular-nums">{listing.price ? priceWords(listing.price) : listing.state === "open" ? "Waits for offers" : "No price given"}</p>
      <div className="text-control text-ink-soft">{children}</div>
    </Link>
  );
}

/** Every open listing, the newest first, or those of one wine or one member. Nothing sorts or compares them by price. */
export function Browse({ wineId, sellerId }: { wineId?: string; sellerId?: string }) {
  return (
    <SignedInOnly why="Listings are for members. Sign in to see what they offer.">
      {(accountId, check) => <Listings key={`${wineId} ${sellerId}`} accountId={accountId} check={check} wineId={wineId} sellerId={sellerId} />}
    </SignedInOnly>
  );
}
function Listings({ accountId, check, wineId, sellerId }: { accountId: string; check: number; wineId?: string; sellerId?: string }) {
  const list = useMarketPages({ view: "browse", wineId, sellerId }, accountId, check);
  const one = wineId ? "this wine" : sellerId ? "this member" : null;
  return (
    <div className="grid gap-md">
      {one ? <p className="text-body-lg">Only listings of {one}.</p> : null}
      <PagedRows
        list={list} rowKey={({ listingId }) => listingId} older="Show earlier listings"
        empty={<p className="text-body-lg">There is no listing{one ? ` of ${one}` : ""} to show you now.{one ? "" : " You can list a sealed bottle from your collection."}</p>}
      >
        {(listing) => <ListingRow listing={listing}><Offered listing={listing} /></ListingRow>}
      </PagedRows>
      {one ? null : <div><AppLink href={CHOOSE}>List one of your bottles</AppLink></div>}
    </div>
  );
}

/** The reader's own listings in every state, the newest first. */
export function MyListings() {
  return (
    <SignedInOnly why="Sign in to see the bottles you listed.">
      {(accountId, check) => <Mine accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}
function Mine({ accountId, check }: { accountId: string; check: number }) {
  const list = useMarketPages({ view: "mine" } satisfies PagedQuery, accountId, check);
  return (
    <>
      {list.held && list.held.rows.length > 0 ? <NotCounted accountId={accountId} check={check} /> : null}
      <PagedRows list={list} rowKey={({ listingId }) => listingId} older="Show earlier listings" empty={(
        <div className="grid justify-items-start gap-md"><p className="text-body-lg">You haven’t listed a bottle yet. Choose a sealed one from your collection.</p><AppLink primary href={CHOOSE}>Choose a bottle</AppLink></div>
      )}>
        {(listing) => (listing.own.hidden ? <Hidden accountId={accountId} listing={listing} onDone={() => list.read("all")} />
          : <ListingRow listing={listing}><p>{ownStateWords(listing, listing.own.outcome)}</p><Waiting own={listing.own} /></ListingRow>)}
      </PagedRows>
    </>
  );
}

/** Without a current age answer both numbers are nought, whatever waits. The list of listings never says so, but that of the questions does. */
function NotCounted({ accountId, check }: { accountId: string; check: number }) {
  const { problem } = useMarketPages({ view: "enquiries", side: "selling" }, accountId, check);
  if (problem?.refused.code !== "PEOPLE_AGE_NEEDED") return null;
  return (
    <div className="mb-md grid justify-items-start gap-sm">
      <p className="text-control">Questions and offers aren’t counted here until you confirm your age.</p>
      <AppLink href="/pilot/people/me">Open your profile</AppLink>
    </div>
  );
}

/** Nothing is said at nought. */
function Waiting({ own: { enquiries, waitingOffers } }: { own: RowOf<{ view: "mine" }>["own"] }) {
  const words = [enquiries > 0 ? `${enquiries} ${enquiries === 1 ? "question" : "questions"}` : null, waitingOffers > 0 ? `${waitingOffers} ${waitingOffers === 1 ? "offer waits" : "offers wait"}` : null].filter(Boolean).join(", ");
  return words ? <p className="font-semibold text-ink">{words}</p> : null;
}

/** One that a moderator hid opens for nobody, so its last steps are here. */
function Hidden({ accountId, listing, onDone }: { accountId: string; listing: RowOf<{ view: "mine" }>; onDone: () => Promise<void> }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className="grid justify-items-start gap-sm">
      <WineHead wine={listing.wine} sizeMl={listing.sizeMl} />
      <p className="text-control">A moderator hid this listing, so nobody can open it. {listing.state === "ended" || listing.state === "agreed" ? ownStateWords(listing, listing.own.outcome) : ""}</p>
      <ListingSteps isHidden accountId={accountId} listing={listing} accepted={listing.own.acceptedOfferId} about={listing.wine?.name ?? "a bottle without a wine page"} steps={sellerSteps(listing).filter((step) => step === "finish" || step === "take_down")} onDone={onDone} onTaken={() => box.current?.closest("li")?.focus()}>
        <AppLink href="/pilot/safety">See the decision</AppLink>
      </ListingSteps>
    </div>
  );
}
