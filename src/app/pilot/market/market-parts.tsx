"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { ListingCard } from "@/domains/pilot/market/port";
import { FORMER_MEMBER, NAME_HIDDEN } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { PRIMARY_LINK } from "../setup/setup-api";
import { bottleWords } from "./market-words";

/** Links, names and notices that the Market screens share. */

export const RISK_NOTICE = "rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink";
export const TEXT_LINK = "inline-flex min-h-11 items-center font-medium underline focus-ring";
/** A line of a bottle's past. What Terroir recorded has a full edge, and what the seller says a dashed one, so they never look the same, also without colour. */
export const pastLine = (said: boolean) => `rounded-r-md border-l-4 bg-surface px-md py-sm ${said ? "border-dashed border-edge" : "border-mark"}`;
export const COLLECTION = "/pilot/collection";
export const MARKET = "/pilot/market";
export const bottlePage = (bottleId: string) => `/pilot/bottles?id=${bottleId}`;
export const listingPage = (listingId: string) => `${MARKET}/listing?id=${listingId}`;

/** A link inside the app. It asks first when the page still holds words that aren't saved. */
export function AppLink({ href, primary = false, label, children }: { href: string; primary?: boolean; /** Its words and more, where several links share the same words. */ label?: string; children: ReactNode }) {
  return <Link href={href} onClick={guarded(href)} aria-label={label} className={primary ? PRIMARY_LINK : SECONDARY_LINK}>{children}</Link>;
}

/** The same, beside this tab, which holds words that aren't saved. */
export const BesideLink = ({ href, look = SECONDARY_LINK, children }: { href: string; look?: string; children: string }) => (
  <a href={href} target="_blank" rel="noopener" className={look}>{children} in another tab</a>
);

/** After a sale, the way to the page where its seller takes the bottle out of their collection. */
export const SoldBottle = ({ own, bottleGone, about }: { own: { bottleId: string; outcome: string | null }; bottleGone: boolean; /** The wine, in a list. */ about?: string }) => (
  own.outcome === "finished" && !bottleGone ? <AppLink href={bottlePage(own.bottleId)} label={about && `See the bottle’s page, ${about}`}>See the bottle’s page</AppLink> : null
);

/** Names a bottle by its wine. Without one, a moderator took the wine's page away. */
export function WineHead({ wine, sizeMl, heading: Heading = "h2" }: { wine: ListingCard["wine"]; sizeMl: number; heading?: "h2" | "h3" }) {
  return (
    <div className="min-w-0">
      <Heading className="wrap-anywhere font-serif text-heading-sm font-bold">{wine ? wine.name : "A bottle without a wine page"}</Heading>
      <p className="wrap-anywhere text-body-lg">{wine ? bottleWords(wine, sizeMl) : `${sizeMl} ml. The page of this wine was taken away.`}</p>
    </div>
  );
}

/** A person's name where it can't be a link. */
export const personWords = (person: ListingCard["seller"]) => (person.state === "member" ? person.displayName : person.state === "hidden" ? NAME_HIDDEN : FORMER_MEMBER);
/** A name inside a sentence, set apart so that its writing direction stays its own. */
export const nameWithin = (person: ListingCard["seller"]) => `\u2068${personWords(person)}\u2069`;

export function PersonName({ person }: { person: ListingCard["seller"] }) {
  if (person.state !== "member") return <p className="font-medium">{personWords(person)}</p>;
  const href = `/pilot/people?id=${person.memberId}`;
  return (
    <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-xs text-control focus-ring">
      <bdi className="wrap-anywhere font-medium underline">{person.displayName}</bdi><span className="text-ink-soft">@{person.handle}</span>
    </Link>
  );
}
