"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FailedRead } from "../people/failed-read";
import { Composer } from "./composer";
import { readLatest } from "./feed-api";
import { FeedFrame, type Kit } from "./feed-frame";
import { PostCard } from "./post-card";
import { useFeedCommand } from "./use-feed-command";
import { useFirstNew, useRows } from "./use-rows";

const PAGE = "/pilot/feed";

/** Everything the reader may see, newest first, with a form for a new post. */
export function FeedClient() {
  return <FeedFrame page={PAGE}>{(kit) => <Latest kit={kit} />}</FeedFrame>;
}

function Latest({ kit }: { kit: Kit }) {
  const { me } = kit, sender = useFeedCommand(me.accountId, kit);
  const { shown, refused, readAgain, growing, showMore } = useRows(readLatest, me);
  const list = useFirstNew(shown?.rows.length ?? 0, growing);
  return (
    <>
      <Composer kit={kit} sender={sender} onPosted={readAgain} />
      <section aria-labelledby="feed-latest" className="grid gap-md">
        <h2 id="feed-latest" className="font-serif text-subheading">Latest posts</h2>
        {refused ? <FailedRead refused={refused} page={PAGE} onRetry={readAgain} /> : null}
        {shown === null ? refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p>
          : shown.rows.length === 0 ? <p className="text-control text-ink-soft">There is nothing to read yet.</p>
            : <ul ref={list} tabIndex={-1} aria-label="Latest posts" className="grid gap-md outline-none">{shown.rows.map((post) => <li key={post.postId} tabIndex={-1} className="outline-none"><PostCard post={post} myId={me.profile.memberId} /></li>)}</ul>}
        {shown?.next ? <PressButton busy={growing} disabled={growing} className="justify-self-start" onClick={showMore}>{growing ? "Loading…" : "Show earlier posts"}</PressButton> : null}
      </section>
    </>
  );
}
