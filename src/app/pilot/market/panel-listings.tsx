"use client";

import { useId, useState } from "react";

import { useSignedInAccount } from "../account/use-signed-in-account";
import { CARD } from "../setup/setup-api";
import { ListingRow, Offered } from "./market-lists";
import { AppLink, MARKET } from "./market-parts";
import { useMarketPages } from "./use-market-pages";

const SHOWN = 3;

/** The newest open listings of one wine or one member, for that wine's or that person's page. Shows nothing when there is none, or when this reader may not see any. */
export function PanelListings({ accountId, ...rest }: Panel) {
  const { state } = useSignedInAccount();
  const [last, setLast] = useState({ state, check: 0 });
  if (last.state !== state) setLast({ state, check: last.check + 1 });
  // A seller can have blocked this reader meanwhile. So each return to the page starts afresh, and no row stands until it was read again.
  return state.kind === "ready" && state.account.accountId === accountId ? <Rows key={last.check} accountId={accountId} {...rest} /> : null;
}

type Panel = { of: { wineId: string } | { sellerId: string }; title: string; accountId: string };
function Rows({ of, title, accountId }: Panel) {
  const id = useId();
  const { held } = useMarketPages({ view: "browse", ...of }, accountId, null);
  if (!held || held.rows.length === 0) return null;
  const all = "wineId" in of ? `${MARKET}?wine=${of.wineId}` : `${MARKET}?seller=${of.sellerId}`;
  return (
    <section aria-labelledby={id} className={CARD}>
      <h2 id={id} className="font-serif text-heading-sm font-bold">{title}</h2>
      <ul className="mt-sm">
        {held.rows.slice(0, SHOWN).map((listing) => <li key={listing.listingId} className="border-t border-rule py-md"><ListingRow listing={listing} heading="h3"><Offered listing={listing} /></ListingRow></li>)}
      </ul>
      {held.rows.length > SHOWN || held.next !== null ? <AppLink href={all}>See all of them</AppLink> : null}
    </section>
  );
}
