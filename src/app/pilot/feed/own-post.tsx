"use client";

import { useId, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Post } from "@/domains/pilot/feed/port";
import { audienceChange } from "@/domains/pilot/feed/rules";
import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { OK_NOTICE, RefusedLine } from "../people/form-parts";
import { AskFirst } from "./ask-first";
import { AudienceField } from "./audience-field";
import { postPage } from "./post-card";
import type { FeedSender } from "./use-feed-command";
import { useWriting } from "./use-writing";

/** What a writer can do with their own post: show it to fewer people, or delete it. */
export function OwnPost({ post, sender, onChanged, onDeleted }: { post: Post; sender: FeedSender; onChanged: () => void; onDeleted: () => void }) {
  const slot = `delete:${post.postId}`;
  return (
    <section aria-label="Your post" className="grid justify-items-start gap-md border-t border-rule pt-md">
      {post.canChange && post.postVersion !== null ? <FewerReaders post={post} version={post.postVersion} sender={sender} onChanged={onChanged} /> : null}
      <AskFirst name="Delete post" label="Delete this post" ask="Its words and photos go for everybody, and that can't be undone. Comments below it stay." yes="Delete it" keep="Keep it"
        busy={sender.busy} sending={sender.sending === slot}
        onYes={async () => {
          const outcome = await sender.send(slot, { kind: "delete_post", postId: post.postId });
          if (outcome?.ok) onDeleted();
          return outcome;
        }} />
    </section>
  );
}

function FewerReaders({ post, version, sender, onChanged }: { post: Post; version: number; sender: FeedSender; onChanged: () => void }) {
  const id = useId(), writing = useWriting(sender, `audience:${post.postId}`);
  const [picked, setPicked] = useState<Audience | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const levels = AUDIENCES.filter((level) => audienceChange(post.audience, level) === "narrower");
  const said = isSaved ? <p role="status" className={OK_NOTICE}>Saved. The new choice counts from now on.</p> : null;
  if (levels.length === 0) return said;
  const audience = picked !== null && levels.includes(picked) ? picked : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (sender.busy) return;
    setIsSaved(false);
    if (audience === null) return setProblem("Choose who can still read it.");
    const outcome = await writing.submit({ kind: "change_audience", postId: post.postId, expectedVersion: version, audience });
    if (outcome === "ok") { setPicked(null); setIsSaved(true); }
    // What is stored now is on the page again, also after a change that somebody else made or an answer that was lost.
    if (outcome !== null) onChanged();
  }
  return (
    <details className="w-full border-t-0! pt-0!">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-control font-medium underline underline-offset-4 focus-ring">Show it to fewer people</summary>
      <form onSubmit={(event) => void save(event)} noValidate aria-label="Show it to fewer people" className="mt-sm grid justify-items-start gap-sm">
        <AudienceField id={id} legend="Who can still read it" levels={levels} value={audience} disabled={sender.busy} problem={problem}
          onChange={(level) => { setPicked(level); setProblem(null); setIsSaved(false); writing.forget(); }} />
        <p className="text-control text-ink-soft">You can&apos;t show it to more people again later. Whoever can&apos;t read it any more loses the comments too.</p>
        {writing.refused ? <RefusedLine refused={writing.refused} page={postPage(post.postId)} /> : null}
        {said}
        <PressButton type="submit" busy={writing.isSending} disabled={sender.busy}>{writing.isSending ? "Saving…" : "Save"}</PressButton>
      </form>
    </details>
  );
}
