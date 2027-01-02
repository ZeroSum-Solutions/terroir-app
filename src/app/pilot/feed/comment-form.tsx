"use client";

import { useId, useState, type FormEvent, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { COMMENT_TEXT_MAX, feedCommandSchema, type FeedCommand } from "@/domains/pilot/feed/port";
import { OK_NOTICE } from "../people/form-parts";
import { useLeaveGuardWithWords } from "../setup/setup-api";
import { tidy, UNSTORABLE } from "./feed-words";
import { postPage } from "./post-card";
import { SendRow } from "./send-row";
import type { FeedSender } from "./use-feed-command";
import type { Writing } from "./use-writing";
import { WritingField } from "./writing-field";

export type ReplyTo = { commentId: string; name: string };

/** Writes a comment on a post, or a reply to one below it. */
export function CommentForm({ postId, showsFollow, replyTo, isReplyGone, writing, text, onText, sender, fieldRef, hasMore, isGone, onKeepReply, onSaved, onRefused }: {
  postId: string; /** Only a producer's followers and team can write here, so a name on a comment tells that the person is one of them. */ showsFollow: boolean;
  replyTo: ReplyTo | null; writing: Writing; text: string; onText: (text: string) => void;
  /** The comment that this answers is not on screen any more, so nobody can answer it now. */
  isReplyGone: boolean;
  sender: FeedSender; fieldRef: RefObject<HTMLTextAreaElement | null>;
  /** There are comments that the reader has not opened yet, so a new one is not on screen. */
  hasMore: boolean;
  /** Whether the writer deleted this comment of theirs here. */
  isGone: (commentId: string) => boolean;
  /** The person doesn't want to answer that comment after all. */
  onKeepReply: () => void;
  onSaved: () => void;
  /** Something about the post or the comment may have changed. */
  onRefused: () => void;
}) {
  const id = useId();
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const held = useLeaveGuardWithWords(text.trim() !== "" || writing.isSending,
    writing.isSending ? "Your comment is still being sent. Wait for the answer, then leave." : "Your comment isn't sent yet. Send it, or empty the field, then leave.");

  function stop(why: string) { setProblem(why); fieldRef.current?.focus(); }
  async function send(command: FeedCommand) {
    setProblem(null); setIsSaved(false);
    const outcome = await writing.submit(command, (receipt) => receipt.kind === "add_comment" && isGone(receipt.commentId));
    if (outcome === "ok") { onText(""); setIsSaved(true); onSaved(); } else if (outcome === "FEED_NOT_FOUND") onRefused();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (writing.isFixed) return;
    const said = tidy(text);
    if (said === "") return stop("Write something first.");
    const command = feedCommandSchema.safeParse({ kind: "add_comment", postId, replyTo: isReplyGone ? null : replyTo?.commentId ?? null, text: said });
    if (!command.success) return stop(UNSTORABLE);
    void send(command.data);
  }
  return (
    <form onSubmit={submit} noValidate aria-label="Write a comment" aria-busy={writing.isSending || undefined} className="grid gap-sm">
      {replyTo ? (
        <div className="flex flex-wrap items-center gap-sm text-control">
          {isReplyGone ? <p>The comment you were replying to isn&apos;t shown any more.{writing.stuck ? "" : " This will be a comment of its own."}</p>
            : <p>Replying to <bdi className="font-medium">{replyTo.name}</bdi></p>}
          <PressButton type="button" size="sm" disabled={writing.isFixed} onClick={() => { onKeepReply(); fieldRef.current?.focus(); }}>Cancel reply</PressButton>
        </div>
      ) : null}
      <WritingField id={id} label={replyTo && !isReplyGone ? "Your reply" : "Your comment"} value={text} most={COMMENT_TEXT_MAX} rows={2} problem={problem} readOnly={writing.isFixed} fieldRef={fieldRef}
        onChange={(value) => { onText(value); setProblem(null); setIsSaved(false); writing.forget(); }} />
      <p className="text-control text-ink-soft">{showsFollow ? "This is for the producer's team and the people who follow it. Your name on a comment tells them that you are one of them." : "Nobody can read your comment who can't read the post."}</p>
      {held}
      <SendRow writing={writing} sender={sender} page={postPage(postId)} name="Send" doing="Sending…" where="with the comments" onAgain={() => { if (writing.stuck) void send(writing.stuck); }} />
      {isSaved ? <p role="status" className={OK_NOTICE}>{hasMore ? "Your comment is saved. It is at the end, after the later comments." : "Your comment is saved."}</p> : null}
    </form>
  );
}
