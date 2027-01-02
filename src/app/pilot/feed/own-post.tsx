"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Post } from "@/domains/pilot/feed/port";
import { audienceChange } from "@/domains/pilot/feed/rules";
import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { OK_NOTICE, RefusedLine } from "../people/form-parts";
import { AskFirst } from "./ask-first";
import { AudienceField } from "./audience-field";
import { PAGE_AUDIENCES, POST_AUDIENCE_WORDS } from "./feed-words";
import { postPage } from "./post-card";
import type { FeedSender } from "./use-feed-command";
import { useFocusAfter, useWriting } from "./use-writing";

/** What a writer can do with their own post: show it to fewer people, or delete it. For a page's post its team's managers too. */
export function OwnPost({ post, sender, onChanged, onDeleted }: { post: Post; sender: FeedSender; onChanged: () => void; onDeleted: () => void }) {
  const slot = `delete:${post.postId}`, canNarrow = post.canChange && post.postVersion !== null;
  return (
    <section aria-label={post.author.state === "page" ? "This post" : "Your post"} className="grid justify-items-start gap-md border-t border-rule pt-md">
      {canNarrow && post.postVersion !== null ? <FewerReaders post={post} version={post.postVersion} sender={sender} onChanged={onChanged} /> : null}
      <div className={canNarrow ? "w-full border-t border-rule pt-md" : "w-full"}>
        <AskFirst name="Delete post" label="Delete this post" ask="Its words, wines and photos go for everybody, and that can't be undone. Comments below it stay." yes="Delete it" keep="Keep it"
          busy={sender.busy} sending={sender.sending === slot}
          onYes={async () => {
            const outcome = await sender.send(slot, { kind: "delete_post", postId: post.postId });
            // Without a clear answer it may be gone: the page is read again.
            if (outcome?.ok) onDeleted(); else if (outcome) onChanged();
            return outcome;
          }} />
      </div>
    </section>
  );
}

function FewerReaders({ post, version, sender, onChanged }: { post: Post; version: number; sender: FeedSender; onChanged: () => void }) {
  const id = useId(), slot = `audience:${post.postId}`, writing = useWriting(sender, slot);
  const part = useFocusAfter(writing), first = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Audience | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const isPage = post.author.state === "page", levels = (isPage ? PAGE_AUDIENCES : AUDIENCES).filter((level) => audienceChange(post.audience, level) === "narrower");
  /** The answer was lost, and the page shows now that nobody else can read it any more than was asked. */
  const { stuck } = writing, isThere = stuck?.kind === "change_audience" && stuck.audience === post.audience, { settle } = sender;
  useEffect(() => { if (isThere) settle(slot); }, [isThere, settle, slot]);
  const said = isSaved || isThere ? <p role="status" className={OK_NOTICE}>{isSaved ? "Saved. The new choice counts from now on." : `${POST_AUDIENCE_WORDS[post.audience].told} now.`}</p> : null;
  if (levels.length === 0) return said;
  const audience = picked !== null && levels.includes(picked) ? picked : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (sender.busy) return;
    setIsSaved(false);
    if (audience === null) { writing.change(); setProblem("Choose who can still read it."); first.current?.focus(); return; }
    const outcome = await writing.submit({ kind: "change_audience", postId: post.postId, expectedVersion: version, audience });
    if (outcome === "ok") { setPicked(null); setIsSaved(true); }
    // What is stored now is on the page again, also after a change that somebody else made or an answer that was lost.
    if (outcome !== null) onChanged();
  }
  return (
    <details className="w-full border-t-0! pt-0!">
      <summary className="min-h-11 cursor-pointer py-2.5 text-control font-medium focus-ring">Show it to fewer people</summary>
      <form onSubmit={(event) => void save(event)} noValidate aria-label="Show it to fewer people" className="mt-sm grid justify-items-start gap-sm">
        <AudienceField id={id} legend="Who can still read it" levels={levels} isPage={isPage} value={audience} disabled={sender.busy} problem={problem} firstRef={first}
          onChange={(level) => { setPicked(level); setProblem(null); setIsSaved(false); writing.forget(); }} />
        <p className="text-control text-ink-soft">You can&apos;t show it to more people again later. Anyone who can no longer read it won&apos;t see its comments either.</p>
        <div ref={part} tabIndex={-1} className="grid w-full justify-items-start gap-sm outline-none">
          {writing.refused && !isThere ? <RefusedLine refused={writing.refused} page={postPage(post.postId)} /> : null}
          {said}
          <PressButton type="submit" busy={writing.isSending} disabled={sender.busy}>{writing.isSending ? "Saving…" : "Save"}</PressButton>
        </div>
      </form>
    </details>
  );
}
