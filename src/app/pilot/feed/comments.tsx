"use client";

import { useRef, useState, type ReactNode, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import type { Comment } from "@/domains/pilot/feed/port";
import { FailedRead } from "../people/failed-read";
import { when } from "../people/follow-words";
import { OK_NOTICE } from "../people/form-parts";
import { nameOf, PersonName } from "../people/person-name";
import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import { AskFirst } from "./ask-first";
import { CommentForm, type ReplyTo } from "./comment-form";
import type { Joined } from "./feed-frame";
import { LikeButton, LikeCount } from "./likes";
import { postPage } from "./post-card";
import type { FeedSender } from "./use-feed-command";
import { useFirstNew, type useRows } from "./use-rows";
import type { Writing } from "./use-writing";

type Shown = Extract<Comment, { state: "shown" }>;
/** How somebody went out of the reader's sight. `unsure`: a block or a mute was sent, and there was no clear answer. */
export type Out = "blocked" | "muted" | "unsure";
export const outOf = (memberId: string, onOut: (memberId: string, how: Out) => void) =>
  ({ onBlocked: () => onOut(memberId, "blocked"), onMuted: () => onOut(memberId, "muted"), onUnsure: () => onOut(memberId, "unsure") });

/** The comment that is being written. The page keeps it, so it outlives a post that closes for a while. */
export type Draft = {
  text: string; setText: (text: string) => void; replyTo: ReplyTo | null; setReplyTo: (to: ReplyTo | null) => void; writing: Writing;
  /** The comments that the writer asked to delete here, and whether the answer says so. What was sent without an answer may be one of them. */
  deletes: RefObject<Map<string, boolean>>;
};

/** The comments below one post, oldest first. `canWrite` is false below a deleted post. */
export function Comments({ postId, me, sender, list, canWrite, draft, onChanged, onOut }: {
  postId: string; me: Joined; sender: FeedSender; list: ReturnType<typeof useRows<Comment>>; canWrite: boolean;
  draft: Draft;
  /** Something was written or deleted: the post and the list are read again. */
  onChanged: () => void;
  onOut: (memberId: string, how: Out) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const { replyTo, setReplyTo, writing, deletes } = draft;
  const [isDeleted, setIsDeleted] = useState(false);
  const { shown, drop } = list;
  const isOffScreen = (commentId: string) => shown !== null && !shown.rows.some((row) => row.commentId === commentId && row.state === "shown");
  const isReplyGone = replyTo !== null && isOffScreen(replyTo.commentId);
  /** Without a yes to the delete, only a whole list without it says that it is gone: it may be on a page that isn't open. */
  const isGone = (commentId: string) => deletes.current.get(commentId) === true || (deletes.current.has(commentId) && shown?.next === null && isOffScreen(commentId));

  async function remove(commentId: string) {
    setIsDeleted(false);
    const outcome = await sender.send(`delete:${commentId}`, { kind: "delete_comment", commentId });
    if (outcome) deletes.current.set(commentId, outcome.ok);
    if (outcome?.ok) { setIsDeleted(true); if (replyTo?.commentId === commentId) setReplyTo(null); drop((row) => row.commentId === commentId); }
    // Without a clear answer it may be gone: all is read again.
    if (outcome) onChanged();
    return outcome;
  }
  return (
    <section aria-labelledby="feed-comments" tabIndex={-1} className="grid gap-md outline-none">
      <h2 id="feed-comments" className="font-serif text-subheading">Comments</h2>
      {canWrite ? <CommentForm postId={postId} replyTo={replyTo} isReplyGone={isReplyGone} writing={writing} text={draft.text} onText={draft.setText} sender={sender} fieldRef={field} hasMore={shown?.next != null}
        isGone={isGone} onKeepReply={() => setReplyTo(null)}
        onSaved={() => { setReplyTo(null); setIsDeleted(false); onChanged(); }} onRefused={onChanged} /> : null}
      {isDeleted ? <p role="status" className={OK_NOTICE}>Your comment is deleted.</p> : null}
      <CommentList postId={postId} list={list}>
        {(row) => (
          <div className="flex flex-wrap gap-xs">
            {row.isMine ? <LikeCount count={row.likes.count} /> : <LikeButton item={{ kind: "comment", id: row.commentId }} name={`Like the comment by ${nameOf(row.author)}`} likes={row.likes} sender={sender} onChanged={onChanged} />}
            {canWrite ? <PressButton size="sm" disabled={writing.isFixed} aria-label={`Reply to ${nameOf(row.author)}`} onClick={() => { setReplyTo({ commentId: row.commentId, name: nameOf(row.author) }); field.current?.focus(); }}>Reply</PressButton> : null}
            {row.isMine ? <AskFirst name="Delete" label={`Delete your comment of ${when(row.at)}`} ask="Its words go for everybody, and that can't be undone." yes="Delete it" keep="Keep it"
              busy={sender.busy} sending={sender.sending === `delete:${row.commentId}`} onYes={() => remove(row.commentId)} />
              : <About row={row} accountId={me.accountId} onOut={onOut} />}
          </div>
        )}
      </CommentList>
    </section>
  );
}

/** The comments that were read, or why there are none. `children` gives what can be done about one, and how many like it. A visitor can do nothing. */
export function CommentList({ postId, list, children }: { postId: string; list: ReturnType<typeof useRows<Comment>>; children?: (row: Shown) => ReactNode }) {
  const { shown, refused, readAgain, growing, showMore } = list, rows = useFirstNew(shown?.rows.length ?? 0, growing);
  const answered = new Map(shown?.rows.map((row) => [row.commentId, row]));
  return (
    <>
      {refused ? <FailedRead refused={refused} page={postPage(postId)} onRetry={readAgain} /> : null}
      {shown === null ? refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p>
        : shown.rows.length === 0 ? <p className="text-control text-ink-soft">There are no comments yet.</p> : (
          <ul ref={rows} tabIndex={-1} aria-label="Comments" className="grid outline-none">
            {shown.rows.map((row) => (
              <li key={row.commentId} tabIndex={-1} className="outline-none grid gap-xs border-t border-rule py-md text-control">
                {row.state === "gone" ? <p className="text-ink-soft">This comment isn&apos;t shown.</p> : (
                  <>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-md"><PersonName person={row.author} isMe={row.isMine} /><p className="text-ledger text-ink-soft">{when(row.at)}</p></div>
                    {row.replyTo === null ? null : <InAnswer to={answered.get(row.replyTo)} />}
                    <WrittenText text={row.text} className="whitespace-pre-wrap wrap-anywhere text-base" />
                    {children ? children(row) : <LikeCount count={row.likes.count} />}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      {shown?.next ? <PressButton busy={growing} disabled={growing} className="justify-self-start" onClick={showMore}>{growing ? "Loading…" : "Show later comments"}</PressButton> : null}
    </>
  );
}

function InAnswer({ to }: { to: Comment | undefined }) {
  return <p className="text-ledger text-ink-soft">Replying to {to?.state === "shown" ? <bdi>{nameOf(to.author)}</bdi> : "a comment that isn't shown"}</p>;
}

/** What can be done about somebody else's comment. */
function About({ row: { commentId, author }, accountId, onOut }: { row: Shown; accountId: string; onOut: (memberId: string, how: Out) => void }) {
  return (
    <>
      <ReportButton item={{ kind: "comment", id: commentId }} accountId={accountId} />
      {author.state === "member" ? <BlockButton memberId={author.memberId} accountId={accountId} {...outOf(author.memberId, onOut)} /> : null}
    </>
  );
}
