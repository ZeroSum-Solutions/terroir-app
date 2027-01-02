"use client";

import { useCallback } from "react";

import { POSTS_PAGE } from "@/domains/pilot/feed/port";
import { ReportButton } from "../safety/report-button";
import { readPersonPosts } from "./feed-api";
import { PostsPart } from "./posts-part";
import type { ReadPosts } from "./use-rows";

/**
 * What one person wrote, as far as this reader may see it. What they wrote for a producer's page is never in it, for nobody. `isForDesk`
 * is for a moderator who goes through it: a report button on each post, a whole page of them at once, and a word when there is none.
 * Another person needs another `key`.
 */
export function PersonPosts({ memberId, accountId, isForDesk = false }: { memberId: string; accountId: string | null; isForDesk?: boolean }) {
  const read: ReadPosts = useCallback((after, signal) => readPersonPosts(memberId, after, signal), [memberId]);
  if (!isForDesk) return <PostsPart read={read} accountId={accountId} empty="There is nothing to read from this person yet." />;
  return (
    <PostsPart read={read} accountId={accountId} first={POSTS_PAGE} isAlwaysThere empty="There are no posts by this person that you can read.">
      {({ postId, canChange }) => canChange ? null : <ReportButton item={{ kind: "post", id: postId }} accountId={accountId} />}
    </PostsPart>
  );
}
