"use client";

import Link from "next/link";
import { useCallback, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { Post } from "@/domains/pilot/feed/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { FailedRead } from "../people/failed-read";
import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import { CARD } from "../setup/setup-api";
import { Comments } from "./comments";
import { readComments } from "./feed-api";
import { FeedFrame, type Kit } from "./feed-frame";
import { OwnPost } from "./own-post";
import { postPage, WholePost } from "./post-card";
import { useBehindSheets } from "./use-behind-sheets";
import { useFeedCommand } from "./use-feed-command";
import { usePost } from "./use-post";
import { useRows } from "./use-rows";

const FEED = "/pilot/feed";
const BackToFeed = () => <Link href={FEED} onClick={guarded(FEED)} className={`${SECONDARY_LINK} justify-self-start`}>All posts</Link>;

/** One post with its comments. A null `id` is a broken link. */
export function PostClient({ id }: { id: string | null }) {
  if (id === null) return <NotFound />;
  return <FeedFrame page={postPage(id)}>{(kit) => <OnePost key={id} id={id} kit={kit} />}</FeedFrame>;
}

/** The same words for every reason, because the server never says which one it is. */
function NotFound() {
  return (
    <section className={`${CARD} grid gap-sm`}>
      <h2 className="font-serif text-subheading">We can&apos;t find that post</h2>
      <p role="status" className="text-control text-ink-soft">The link may be wrong, or the post was removed or isn&apos;t shown to you.</p>
      <BackToFeed />
    </section>
  );
}

function OnePost({ id, kit }: { id: string; kit: Kit }) {
  const { me, done } = kit, { part, show } = useBehindSheets();
  const sender = useFeedCommand(me.accountId, kit);
  const { shown, refused, readAgain } = usePost(id, me, show);
  const list = useRows(useCallback((after: string | null, signal: AbortSignal) => readComments(id, after, signal), [id]), me, show);
  /** The reader deleted it here, so a page without it needs no "we can't find it". */
  const [isMyDelete, setIsMyDelete] = useState(false);
  const { readAgain: readListAgain } = list;
  const allAgain = () => { readAgain(); readListAgain(); };
  const isMissing = refused?.code === "FEED_NOT_FOUND";
  return (
    <div ref={part} tabIndex={-1} className="grid gap-xl outline-none">
      <BackToFeed />
      {refused && !isMissing ? <FailedRead refused={refused} page={postPage(id)} onRetry={allAgain} /> : null}
      {isMissing ? isMyDelete ? null : <NotFound />
        : shown === null ? refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p> : (
          <>
            {shown.state === "deleted" ? <p className="text-control text-ink-soft">This post was deleted. The comments below it stay.</p> : (
              <div className={`${CARD} grid gap-md`}>
                <WholePost post={shown.post} myId={me.profile.memberId} />
                {shown.post.canDelete ? <OwnPost post={shown.post} sender={sender} onChanged={allAgain}
                  onDeleted={() => { setIsMyDelete(true); done("Your post is deleted.", { takesFocus: true }); allAgain(); }} />
                  : <About post={shown.post} accountId={me.accountId} onBlocked={() => { done("You don't see each other's posts and comments any more.", { takesFocus: true }); allAgain(); }} onMuted={allAgain} />}
              </div>
            )}
            <Comments postId={id} me={me} sender={sender} list={list} canWrite={shown.state === "shown"} onChanged={allAgain} />
          </>
        )}
    </div>
  );
}

/** What can be done about somebody else's post. */
function About({ post: { postId, author }, accountId, onBlocked, onMuted }: { post: Post; accountId: string; onBlocked: () => void; onMuted: () => void }) {
  return (
    <div className="flex flex-wrap gap-sm">
      <ReportButton item={{ kind: "post", id: postId }} accountId={accountId} />
      {author.state === "member" ? <BlockButton memberId={author.memberId} accountId={accountId} onBlocked={onBlocked} onMuted={onMuted} /> : null}
    </div>
  );
}
