"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Kit } from "./feed-frame";
import { PostForm, usePostDraft } from "./post-form";
import type { FeedSender } from "./use-feed-command";

/** The way to a new post. The form stays away until it is asked for, so that the posts come first. */
export function Composer({ kit, sender, where, onPosted }: { kit: Kit; sender: FeedSender; /** Where the post shows, in a sentence. */ where: string; onPosted: () => void }) {
  const [isOpen, setIsOpen] = useState(false), draft = usePostDraft(sender);
  const opener = useRef<HTMLButtonElement>(null), wasPutAway = useRef(false);
  useEffect(() => { if (!isOpen && wasPutAway.current) { wasPutAway.current = false; opener.current?.focus(); } }, [isOpen]);
  if (!isOpen) return <PressButton ref={opener} tone="primary" className="justify-self-start" onClick={() => { kit.unsay(); setIsOpen(true); }}>Write a post</PressButton>;
  return (
    <PostForm draft={draft} accountId={kit.me.accountId} sender={sender} page="/pilot/feed" where={where} onSend={kit.unsay}
      onPosted={() => { draft.clear(); kit.done("Your post is shared.", { takesFocus: true }); setIsOpen(false); onPosted(); }}
      head={(
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-sm">
          <h2 className="font-serif text-subheading">Write a post</h2>
          {draft.isDirty || draft.writing.isFixed ? null : <PressButton type="button" size="sm" onClick={() => { draft.clear(); wasPutAway.current = true; setIsOpen(false); }}>Not now</PressButton>}
        </div>
      )} />
  );
}
