import { WrittenText } from "@/components/terroir-ui/written-text";
import type { OwnReview, ReviewRow } from "@/domains/pilot/reviews/port";
import { POST_AUDIENCE_WORDS } from "../feed/feed-words";
import { PersonName } from "../people/person-name";
import { ReportButton } from "../safety/report-button";
import { agoWords, vintageLabel } from "./reviews-words";
import styles from "./reviews.module.css";
import { Stars } from "./stars";

type Said = Pick<ReviewRow, "halfStars" | "vintage" | "text" | "writtenAt" | "changedAt" | "byProducer">;
/** The stars, the vintage, when, and the words. Plain text: what somebody typed is never read as anything else. */
export function ReviewBody({ review: { halfStars, vintage, text, writtenAt, changedAt, byProducer }, withVintage }: { review: Said; withVintage: boolean }) {
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-sm gap-y-xs text-control">
        <Stars halfStars={halfStars} />
        {withVintage && vintage !== null ? <span className="font-medium">{vintageLabel(vintage)}</span> : null}
        <span className="text-ink-soft">{agoWords(writtenAt)}{changedAt ? ", changed later" : ""}</span>
      </p>
      {byProducer ? <p className="text-body-sm"><span className={styles.mark}>Works or worked for the producer</span> Not counted in the rating.</p> : null}
      {text ? <WrittenText text={text} className={`${styles.words} text-body`} /> : null}
    </>
  );
}

export function ReviewEntry({ review, withVintage, accountId }: { review: ReviewRow; withVintage: boolean; accountId: string | null }) {
  return (
    <article className="grid justify-items-start gap-xs">
      <PersonName person={review.author} isMe={review.own !== null} />
      <ReviewBody review={review} withVintage={withVintage} />
      {review.own === null ? <ReportButton item={{ kind: "wine_review", id: review.reviewId }} accountId={accountId} /> : null}
    </article>
  );
}

/** The reader's own review with who may read it, and the versions before it, which nobody else can read. */
export function OwnReviewBody({ review }: { review: OwnReview }) {
  return (
    <>
      <ReviewBody review={review} withVintage={false} />
      <p className="text-body-sm text-ink-soft">{review.hidden ? "A moderator hid this. Only you see it, and it isn't in the rating." : `${POST_AUDIENCE_WORDS[review.audience].told}.`}</p>
      {review.earlier.length > 0 ? (
        <details className="w-full">
          <summary className="min-h-11 cursor-pointer py-2.5 text-control font-medium focus-ring">Your earlier versions</summary>
          <ul>
            {review.earlier.map(({ halfStars, text, at }) => (
              <li key={at} className="grid justify-items-start gap-xs border-t border-rule py-sm">
                <p className="flex flex-wrap items-center gap-sm text-control"><Stars halfStars={halfStars} /><span className="text-ink-soft">{agoWords(at)}</span></p>
                {text ? <WrittenText text={text} className={`${styles.words} text-control`} /> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
