"use client";

import Link from "next/link";
import { useCallback } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import { ROWS_PAGE, type FeedRead } from "@/domains/pilot/feed/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { when } from "../people/follow-words";
import { ReportButton } from "../safety/report-button";
import { CARD } from "../setup/setup-api";
import { readPersonComments } from "./feed-api";
import { ListPart } from "./list-part";
import { postPage } from "./post-card";
import type { Read } from "./use-rows";

type Row = FeedRead<"person_comments">["rows"][number];
type Props = { memberId: string; accountId: string | null };

/** The server tells nobody that there is such a list, so its own words would say that the comments are gone. */
const NOT_NOW = "Only a moderator can read this list, and you can't act as one now.";

/**
 * What one person wrote below posts, for a moderator who goes through it. Nobody else gets this list: all that somebody said in one
 * place makes it easy to follow them around. What they wrote below a post that this moderator can't open isn't in it.
 * A moderator who looks at their own has the report button too, and Safety refuses that report.
 */
export function PersonComments(props: Props) {
  // Nothing about one person or for one reader stays for the next.
  return <CommentsNow key={`${props.memberId} ${props.accountId}`} {...props} />;
}

function CommentsNow({ memberId, accountId }: Props) {
  const read: Read<Row> = useCallback(async (after, signal) => {
    const sent = await readPersonComments(memberId, after, signal);
    return !sent.ok && sent.code === "FEED_NOT_FOUND" ? { ...sent, message: NOT_NOW } : sent;
  }, [memberId]);
  return (
    <ListPart title="Comments" more="Show more comments" empty="There are no comments by this person that you can read." read={read} accountId={accountId}
      first={ROWS_PAGE} isAlwaysThere idOf={({ commentId }) => commentId}>
      {({ commentId, postId, text, at }) => (
        <article aria-label={`Comment of ${when(at)}`} className={`${CARD} grid gap-sm`}>
          <p className="text-ledger text-ink-soft">{when(at)}</p>
          <WrittenText text={text} className="whitespace-pre-wrap wrap-anywhere" />
          <div className="flex flex-wrap gap-sm">
            <Link href={postPage(postId)} onClick={guarded(postPage(postId))} className={SECONDARY_LINK}>Open the post it is below</Link>
            <ReportButton item={{ kind: "comment", id: commentId }} accountId={accountId} />
          </div>
        </article>
      )}
    </ListPart>
  );
}
