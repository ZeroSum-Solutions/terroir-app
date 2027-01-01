import type { ReactNode } from "react";

import type { ListingCard, SellerStep } from "@/domains/pilot/market/port";

import { AskedSteps, type AskedStep } from "./asked-steps";

type Ask = Exclude<SellerStep, "change" | "accept">;
type Listed = Pick<ListingCard, "listingId" | "state" | "bottleGone" | "seller">;
function asksOf({ listingId, state, bottleGone, seller }: Listed, acceptedOfferId: string | null, isHidden: boolean): Partial<Record<Ask, AskedStep>> {
  const stays = bottleGone ? "" : " The bottle stays in your collection.";
  return {
    finish: {
      button: "The sale is done", title: "Is the sale done?", description: `The listing ends for good.${isHidden || seller.state !== "member" ? "" : " You and the buyer can still read all of it. Others who asked about it still see the listing, without your note."}${bottleGone ? "" : " The bottle stays in your collection until you take it out."}`, primary: !isHidden,
      command: { kind: "end_listing", listingId, outcome: "finished", acceptedOfferId },
    },
    ...(acceptedOfferId === null ? {} : { reopen: {
      button: "Show it again", title: "Did the sale fall through?", command: { kind: "reopen_listing", listingId, acceptedOfferId },
      description: "The offer you accepted is closed. Members can see the listing again if its days aren’t over. Offers that were closed before don’t come back.",
    } }),
    take_down: {
      button: "Take it down", title: "Take this listing down?", command: { kind: "end_listing", listingId, outcome: "taken_down", acceptedOfferId },
      // Somebody who is suspended can't list anything, and an accepted offer hides that they are.
      description: `It ends for good, and ${state === "agreed" ? "the offer that you accepted is closed, so the sale is off" : "every offer on it is closed"}.${stays}${!bottleGone && (state === "open" || state === "expired") ? " You can list it again." : ""}`,
    },
  };
}

/** The seller's steps on a listing that need a second yes, as buttons. */
export function ListingSteps({ listing, accepted, isHidden = false, steps, ...rest }: {
  accountId: string; listing: Listed; /** The offer that they said yes to, as the page shows it. */ accepted: string | null; /** By a moderator, so nobody can open it. */ isHidden?: boolean; about?: string; steps: readonly SellerStep[];
  onStart?: () => void; onDone: () => Promise<void>; onTaken: () => void; children?: ReactNode;
}) {
  return <AskedSteps {...rest} of={listing} state={listing.state} steps={Object.entries(asksOf(listing, accepted, isHidden)).filter(([step]) => steps.includes(step as Ask)).map(([, asked]) => asked)} />;
}
