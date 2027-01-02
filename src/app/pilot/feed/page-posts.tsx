"use client";

import { useCallback, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import { recheckAccount } from "@/lib/pilot/page-account";
import { OK_NOTICE } from "../people/form-parts";
import { producerHref } from "../producers/producer-words";
import { SafetySheet } from "../safety/safety-sheet";
import { useOnClear, useSessionRevision } from "../setup/setup-api";
import { readPagePosts } from "./feed-api";
import { WordsToCopy } from "./kept-words";
import { PostForm, usePostDraft } from "./post-form";
import { PostsPart } from "./posts-part";
import { useFeedCommand, type FeedSender } from "./use-feed-command";
import type { ReadPosts } from "./use-rows";

const OVER = "You can't write for this page now.", NOT_NOW = `${OVER} You may have left its team, or a moderator hid the page. Copy your words if you want to keep them.`;
/** The page around finds out by itself who is here, and nothing below it says more about what was sent. */
const TOLD = { onSomeoneElse: recheckAccount, onUnknown: () => {} };

type Props = {
  pageId: string; /** The producer's, as its page shows it. */ name: string;
  /** The reader is on the team that runs the page now, and nobody hid it. The database asks that again. */ mayWrite: boolean;
  accountId: string | null;
  /** What the page says about the reader now. Who follows it reads its posts for followers too, so with another answer the posts are read again. */ iFollow?: "no" | "yes";
  /** Grows each time that the person asks to drop what they typed here. A post on its way still gets its answer. */ cleared: number;
  /** A post was written, or it turned out that this person can't write for the page any more. */ onChanged: () => void;
};

/** What a producer's page wrote, for everyone, and for its team the way to write more. Nobody else learns who on the team wrote a post. */
export function PagePosts(props: Props) {
  const { changes } = useSessionRevision();
  // Nothing that was read or typed for somebody stays for whoever comes after them, and no sheet waits for an answer that was theirs.
  return <PostsNow key={`${props.pageId} ${props.accountId} ${changes}`} {...props} />;
}

function PostsNow({ onChanged, iFollow = "no", ...writing }: Props) {
  const { pageId, mayWrite, accountId } = writing;
  const read: ReadPosts = useCallback((after, signal) => readPagePosts(pageId, after, signal), [pageId]);
  const [turn, setTurn] = useState(0), [couldWrite, setCouldWrite] = useState(mayWrite), [followed, setFollowed] = useState(iFollow);
  if (iFollow !== followed) { setFollowed(iFollow); setTurn((value) => value + 1); }
  if (mayWrite && !couldWrite) setCouldWrite(true);
  const changed = () => { setTurn((value) => value + 1); onChanged(); };
  return (
    <PostsPart read={read} accountId={accountId} turn={turn} kept="posts" empty="There is nothing to read from this producer yet."
      head={couldWrite && accountId !== null ? <WriteAs {...writing} accountId={accountId} onChanged={changed} onEmpty={() => setCouldWrite(false)} /> : null} />
  );
}

/** The form stands in a sheet: the page around keeps newer answers back while one is open. What was typed stays here when it is closed, also for somebody who can't write for the page any more. */
function WriteAs({ pageId, name, mayWrite, accountId, cleared, onChanged, onEmpty }: Props & { accountId: string; /** They can't, and nothing of theirs is left here. */ onEmpty: () => void }) {
  const { send, ...rest } = useFeedCommand(accountId, TOLD);
  /** A post may be there without a clear answer, so closing the form looks for it. */
  const mayBeThere = useRef(false);
  const sender: FeedSender = {
    ...rest,
    send: async (slot, command) => {
      const outcome = await send(slot, command);
      if (outcome && !outcome.ok && outcome.maybe) mayBeThere.current = true;
      if (!outcome || outcome.ok || outcome.code !== "FEED_NOT_FOUND") return outcome;
      onChanged();
      return { ...outcome, message: outcome.message.replace(FEED_REFUSALS.FEED_NOT_FOUND.message, NOT_NOW) };
    },
  };
  const draft = usePostDraft(sender, !mayWrite), opener = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false), [isShared, setIsShared] = useState(false);
  const title = `Write as ${name}`;
  useOnClear(cleared, () => { draft.clear(); if (!mayWrite) onEmpty(); });
  if (isOpen && !mayWrite) setIsOpen(false);
  function close() {
    setIsOpen(false);
    if (mayBeThere.current) { mayBeThere.current = draft.writing.stuck !== null; onChanged(); }
    if (!draft.writing.stuck && !draft.isDirty) draft.clear();
  }
  if (!mayWrite) return draft.text.trim() === "" ? null : <WordsToCopy why={OVER} text={draft.text} held={draft.held} onDone={() => { draft.clear(); onEmpty(); }} />;
  return (
    <div className="grid justify-items-start gap-sm">
      <PressButton ref={opener} tone="primary" aria-haspopup="dialog" className="wrap-anywhere" onClick={() => { setIsShared(false); setIsOpen(true); }}>{draft.isDirty ? "Go on with your post" : title}</PressButton>
      {isOpen ? null : draft.held}
      <div role="status" className="empty:hidden">{isShared ? <p className={OK_NOTICE}>The post is shared.</p> : null}</div>
      {isOpen ? (
        <SafetySheet title={title} opener={opener} notice={draft.writing.refused?.message ?? null} busy={draft.writing.isSending} onClose={close}>
          <p className="text-control text-ink-soft">Readers see the name of the page and “posted by a team member”. Your team can see that it was you.</p>
          <PostForm draft={draft} accountId={accountId} sender={sender} asPage={pageId} page={producerHref(pageId)} where="among the posts of this page"
            onPosted={() => { draft.clear(); setIsOpen(false); setIsShared(true); onChanged(); }} />
          <PressButton disabled={draft.writing.isSending} className="justify-self-start" onClick={close}>{draft.writing.refused?.code === "FEED_NOT_FOUND" ? "Close" : draft.isDirty ? "Close, and keep what you wrote here" : "Not now"}</PressButton>
        </SafetySheet>
      ) : null}
    </div>
  );
}
