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
import { useWriting } from "./use-writing";
import { WritingField } from "./writing-field";

export type ReplyTo = { commentId: string; name: string };

/** Writes a comment on a post, or an answer to one below it. */
export function CommentForm({ postId, replyTo, sender, fieldRef, hasMore, onKeepReply, onSaved, onRefused }: {
  postId: string; replyTo: ReplyTo | null; sender: FeedSender; fieldRef: RefObject<HTMLTextAreaElement | null>;
  /** There are comments that the reader has not opened yet, so a new one is not on screen. */
  hasMore: boolean;
  /** The person doesn't want to answer that comment after all. */
  onKeepReply: () => void;
  onSaved: () => void;
  /** Something about the post or the comment may have changed. */
  onRefused: () => void;
}) {
  const id = useId(), writing = useWriting(sender, `comment:${postId}`);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const held = useLeaveGuardWithWords(text.trim() !== "" || writing.isSending,
    writing.isSending ? "Your comment is still being sent. Wait for the answer, then leave." : "Your comment isn't sent yet. Send it, or empty the field, then leave.");

  function stop(why: string) { setProblem(why); fieldRef.current?.focus(); }
  async function send(command: FeedCommand) {
    setProblem(null); setIsSaved(false);
    const outcome = await writing.submit(command);
    if (outcome === "ok") { setText(""); setIsSaved(true); onSaved(); } else if (outcome === "FEED_NOT_FOUND") onRefused();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (writing.isFixed) return;
    const said = tidy(text);
    if (said === "") return stop("Write something first.");
    const command = feedCommandSchema.safeParse({ kind: "add_comment", postId, replyTo: replyTo?.commentId ?? null, text: said });
    if (!command.success) return stop(UNSTORABLE);
    void send(command.data);
  }
  return (
    <form onSubmit={submit} noValidate aria-label="Write a comment" aria-busy={writing.isSending || undefined} className="grid gap-sm">
      {replyTo ? (
        <div className="flex flex-wrap items-center gap-sm text-control">
          <p>In answer to <bdi className="font-medium">{replyTo.name}</bdi></p>
          <PressButton type="button" size="sm" disabled={writing.isFixed} onClick={() => { onKeepReply(); fieldRef.current?.focus(); }}>Don&apos;t answer them</PressButton>
        </div>
      ) : null}
      <WritingField id={id} label={replyTo ? "Your answer" : "Your comment"} value={text} most={COMMENT_TEXT_MAX} rows={2} problem={problem} readOnly={writing.isFixed} fieldRef={fieldRef}
        onChange={(value) => { setText(value); setProblem(null); setIsSaved(false); writing.forget(); }} />
      <p className="text-control text-ink-soft">Whoever can read the post can read your comment.</p>
      {held}
      <SendRow writing={writing} sender={sender} page={postPage(postId)} name="Send" doing="Sending…" where="with the comments" onAgain={() => { if (writing.stuck) void send(writing.stuck); }} />
      {isSaved ? <p role="status" className={OK_NOTICE}>{hasMore ? "Your comment is saved. It is at the end, after the later comments." : "Your comment is saved."}</p> : null}
    </form>
  );
}
