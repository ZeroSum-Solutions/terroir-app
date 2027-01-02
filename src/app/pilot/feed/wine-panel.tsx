"use client";

import { useCallback } from "react";

import type { WinePanelProps } from "../shell/wine-panels";
import { readWinePosts } from "./feed-api";
import { PostsPart } from "./posts-part";
import type { ReadPosts } from "./use-rows";

/** Posts that name this wine, or the chosen vintage. Another vintage starts them over. */
export const WinePanel = (props: WinePanelProps) => <WinePosts key={props.editionId} {...props} />;

function WinePosts({ wineId, editionId, accountId }: WinePanelProps) {
  const read: ReadPosts = useCallback((after, signal) => readWinePosts({ wineId, editionId }, after, signal), [wineId, editionId]);
  return <PostsPart read={read} accountId={accountId} kept="posts" empty={`There is nothing to read about this ${editionId === null ? "wine" : "vintage"} yet.`} />;
}
