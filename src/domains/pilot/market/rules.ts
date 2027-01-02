import { canReport, canSee, type SeeFacts } from "@/domains/pilot/safety/port";

/**
 * Market's rules as plain functions, for the fake and the screens. The database applies the same ones: the first two decide what
 * its commands allow, the others are Market's part of `can_see` and `could_open` (Safety).
 */

/**
 * What a listing is now. Only an open one is on show and takes enquiries and offers.
 *   agreed       the seller accepted an offer      expired      its days are over; the seller can list it again
 *   bottle_gone  the bottle isn't sealed any more  paused       the seller is turned off, or suspended
 *   ended        the seller ended it
 * A suspension over something that readers see without learning who wrote it pauses nothing, because the moment would tell them:
 * a price, a post by a producer's page, or what is left of a closed profile (Safety, "What others stop seeing"). So an open listing
 * can have a seller who can't answer until the suspension ends. They can still decline an offer and take the listing down.
 */
export const LISTING_STATES = ["open", "agreed", "bottle_gone", "paused", "expired", "ended"] as const;
export type ListingState = (typeof LISTING_STATES)[number];

export type ListingFacts = {
  ended: boolean;
  /** An offer on it is accepted. */
  agreed: boolean;
  /** The bottle was opened, finished or retired since. This is never taken back. */
  bottleGone: boolean;
  sellerAway: boolean;
  expired: boolean;
};

/** An agreement outlasts the bottle: opening it doesn't undo what the two agreed. */
export function listingState(facts: ListingFacts): ListingState {
  if (facts.ended) return "ended";
  if (facts.agreed) return "agreed";
  if (facts.bottleGone) return "bottle_gone";
  if (facts.sellerAway) return "paused";
  return facts.expired ? "expired" : "open";
}

/** `finish` and `take_down` are the two ways to end a listing. */
export type SellerStep = "change" | "accept" | "reopen" | "finish" | "take_down";

/**
 * What the seller can do with a listing now, in the order a screen shows it. Whether the seller may act at all is Safety's to say. One
 * that a moderator hid can only be taken down or finished.
 */
export function sellerSteps({ state, bottleGone }: { state: ListingState; bottleGone: boolean }): SellerStep[] {
  const can: Record<SellerStep, boolean> = {
    change: state === "open" || state === "expired",
    accept: state === "open",
    reopen: state === "agreed" && !bottleGone,
    finish: state === "agreed",
    take_down: state !== "ended",
  };
  return (Object.keys(can) as SellerStep[]).filter((step) => can[step]);
}

/** As in Safety, and `withdrawn` also stands for an account that was turned off. A listing's audience is always `members`, so nobody chooses one and a follow opens nothing. */
type Seen = Omit<SeeFacts, "audience" | "follows">;
const asMembers = (facts: Seen): SeeFacts => ({ ...facts, audience: "members", follows: false });

/**
 * `own`: the seller. `enquired`: the reader has asked about it, so they still see it when it is off show, also once it ended:
 * a false claim often shows only after the bottle has changed hands. A paused one is shut to them too, because the state would tell
 * them that the seller is suspended. Everyone else sees open ones only.
 */
export type ListingSeen = Seen & { state: ListingState; enquired: boolean };
export function canSeeListing(facts: ListingSeen): boolean {
  return (facts.own || facts.state === "open" || (facts.enquired && facts.state !== "paused")) && canSee(asMembers(facts));
}
export function canReportListing(facts: ListingSeen): boolean {
  return (facts.enquired || facts.state === "open") && canReport(asMembers(facts));
}

/** `own`: the buyer, who wrote it. `asked`: the seller, whom it was written to. Nobody else ever sees it. */
export type EnquirySeen = Seen & { asked: boolean };
export function canSeeEnquiry(facts: EnquirySeen): boolean {
  return (facts.own || facts.asked) && canSee(asMembers(facts));
}
export function canReportEnquiry(facts: EnquirySeen): boolean {
  return facts.asked && canReport(asMembers(facts));
}
