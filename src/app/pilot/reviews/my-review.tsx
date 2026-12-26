"use client";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { OwnReview } from "@/domains/pilot/reviews/port";
import type { NamedWine } from "@/domains/pilot/wines/port";
import { readingTime } from "@/domains/setup/reading-time";

import { AppLink, Counting, Note, sightWords, signInHere, Stars } from "./review-parts";
import { aboutWords } from "./review-words";

/** The way in for somebody who can't write yet: a visitor signs in, and an account that hasn't joined joins. The red button is the page's. */
export function WayIn({ signedIn }: { signedIn: boolean }) {
  if (signedIn) return <div className="mt-sm"><AppLink href="/pilot/people/join" className={SECONDARY_LINK}>Join to write a review</AppLink></div>;
  // The address is known only in the browser, and it says which wine to come back to.
  return <a href="/login" onClick={(event) => { event.currentTarget.href = signInHere(); }} className={`mt-sm ${SECONDARY_LINK}`}>Sign in to write a review</a>;
}

/** The reader's own review of the vintage on the page, and the way to write or change it. */
export function MyReview({ wine, mine, drafted, onWrite }: {
  wine: NamedWine; mine: OwnReview | null; /** Words for this vintage were typed in this tab and not saved. */ drafted: boolean; onWrite: () => void;
}) {
  if (mine === null) return <PressButton className="mt-sm" onClick={onWrite}>{drafted ? "Go on with your review" : "Write a review"}</PressButton>;
  return (
    <div className="mt-sm rounded-md bg-surface-raised p-md text-control">
      <h3 className="font-medium">Your review {aboutWords(wine)}</h3>
      {mine.state === "hidden" ? <p className="mt-xs">A moderator hid your review, so nobody else can see it and it can’t be changed.</p> : (
        <>
          <p><Stars halfStars={mine.halfStars} /></p>
          {mine.note === null ? null : <Note>{mine.note}</Note>}
          <p className="mt-xs text-ink-soft">{sightWords(mine)} Saved {readingTime(mine.savedAt)}</p>
          <Counting byProducer={mine.byProducer} counted={mine.counted} />
        </>
      )}
      {mine.state === "hidden" ? null : <PressButton className="mt-sm" onClick={onWrite}>{drafted ? "Go on editing" : "Edit"}</PressButton>}
    </div>
  );
}
