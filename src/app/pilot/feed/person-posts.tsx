"use client";

import { useCallback } from "react";

import { POSTS_PAGE } from "@/domains/pilot/feed/port";
import { ReportButton } from "../safety/report-button";
import { readPersonPosts } from "./feed-api";
import { PostsPart } from "./posts-part";
import type { ReadPosts } from "./use-rows";

type Props = { memberId: string; accountId: string | null; isForDesk?: boolean };

/**
 * What one person wrote, as far as this reader may see it. What they wrote for a producer's page is never in it, for nobody. `isForDesk`
 * is for a moderator who goes through it: a report button on each post, a whole page of them at once, and a word when there is none.
 */
export function PersonPosts(props: Props) {
  // Nothing about one person or for one reader stays for the next.
  return <PostsNow key={`${props.memberId} ${props.accountId}`} {...props} />;
}

function PostsNow({ memberId, accountId, isForDesk = false }: Props) {
  const read: ReadPosts = useCallback((after, signal) => readPersonPosts(memberId, after, signal), [memberId]);
  if (!isForDesk) return <PostsPart read={read} accountId={accountId} kept="posts" empty="There is nothing to read from this person yet." />;
  return (
    <PostsPart read={read} accountId={accountId} first={POSTS_PAGE} isAlwaysThere empty="There are no posts by this person that you can read.">
      {({ postId, canChange }) => canChange ? null : <ReportButton item={{ kind: "post", id: postId }} accountId={accountId} />}
    </PostsPart>
  );
}
