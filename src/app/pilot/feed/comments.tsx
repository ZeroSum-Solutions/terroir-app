"use client";

import { useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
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
import { postPage } from "./post-card";
import type { FeedSender } from "./use-feed-command";
import type { useRows } from "./use-rows";

type Shown = Extract<Comment, { state: "shown" }>;

/** The comments below one post, oldest first. `canWrite` is false below a deleted post. */
export function Comments({ postId, me, sender, list, canWrite, onChanged }: {
  postId: string; me: Joined; sender: FeedSender; list: ReturnType<typeof useRows<Comment>>; canWrite: boolean;
  /** Something was written, deleted or blocked: the post and the list are read again. */
  onChanged: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [replyTo, setReplyTo] = useState<ReplyTo | null>(null);
  const [isDeleted, setIsDeleted] = useState(false);
  const { shown, refused, readAgain, growing, showMore } = list;
  const answered = new Map(shown?.rows.map((row) => [row.commentId, row]));

  async function remove(commentId: string) {
    setIsDeleted(false);
    const outcome = await sender.send(`delete:${commentId}`, { kind: "delete_comment", commentId });
    if (outcome?.ok) { setIsDeleted(true); if (replyTo?.commentId === commentId) setReplyTo(null); onChanged(); }
    return outcome;
  }
  return (
    <section aria-labelledby="feed-comments" tabIndex={-1} className="grid gap-md outline-none">
      <h2 id="feed-comments" className="font-serif text-subheading">Comments</h2>
      {canWrite ? <CommentForm postId={postId} replyTo={replyTo} sender={sender} fieldRef={field} hasMore={shown?.next != null} onKeepReply={() => setReplyTo(null)}
        onSaved={() => { setReplyTo(null); setIsDeleted(false); onChanged(); }} onRefused={onChanged} /> : null}
      {isDeleted ? <p role="status" className={OK_NOTICE}>Your comment is deleted.</p> : null}
      {refused ? <FailedRead refused={refused} page={postPage(postId)} onRetry={readAgain} /> : null}
      {shown === null ? refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p>
        : shown.rows.length === 0 ? <p className="text-control text-ink-soft">There are no comments yet.</p> : (
          <ul tabIndex={-1} aria-label="Comments" className="grid outline-none">
            {shown.rows.map((row) => (
              <li key={row.commentId} className="grid gap-xs border-t border-rule py-md text-control">
                {row.state === "gone" ? <p className="text-ink-soft">This comment isn&apos;t shown.</p> : (
                  <>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-md"><PersonName person={row.author} isMe={row.isMine} /><p className="text-ink-soft">{when(row.at)}</p></div>
                    {row.replyTo === null ? null : <InAnswer to={answered.get(row.replyTo)} />}
                    <p dir="auto" className="whitespace-pre-wrap wrap-anywhere text-base">{row.text}</p>
                    <div className="flex flex-wrap gap-xs">
                      {canWrite ? <PressButton size="sm" disabled={sender.busy} aria-label={`Answer ${nameOf(row.author)}`} onClick={() => { setReplyTo({ commentId: row.commentId, name: nameOf(row.author) }); field.current?.focus(); }}>Answer</PressButton> : null}
                      {row.isMine ? <AskFirst name="Delete" label={`Delete your comment of ${when(row.at)}`} ask="Its words go for everybody, and that can't be undone." yes="Delete it" keep="Keep it"
                        busy={sender.busy} sending={sender.sending === `delete:${row.commentId}`} onYes={() => remove(row.commentId)} />
                        : <About row={row} accountId={me.accountId} onChanged={onChanged} />}
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      {shown?.next ? <PressButton busy={growing} disabled={growing} className="justify-self-start" onClick={showMore}>{growing ? "Loading…" : "Show later comments"}</PressButton> : null}
    </section>
  );
}

function InAnswer({ to }: { to: Comment | undefined }) {
  return <p className="text-ink-soft">In answer to {to?.state === "shown" ? <bdi>{nameOf(to.author)}</bdi> : "a comment that isn't shown"}</p>;
}

/** What can be done about somebody else's comment. */
function About({ row: { commentId, author }, accountId, onChanged }: { row: Shown; accountId: string; onChanged: () => void }) {
  return (
    <>
      <ReportButton item={{ kind: "comment", id: commentId }} accountId={accountId} />
      {author.state === "member" ? <BlockButton memberId={author.memberId} accountId={accountId} onBlocked={onChanged} onMuted={onChanged} /> : null}
    </>
  );
}
