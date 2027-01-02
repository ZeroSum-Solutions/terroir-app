"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { FeedItem, Post } from "@/domains/pilot/feed/port";
import { RISK_NOTICE } from "../people/form-parts";
import { useSettledPress } from "../safety/settled-press";
import { countOf } from "./feed-words";
import type { FeedSender } from "./use-feed-command";

type Likes = Post["likes"];

/** How many people like it. Nobody reads here who they are. */
export const LikeCount = ({ count }: { count: number }) => count === 0 ? null : <p className="self-center text-control text-ink-soft">{countOf(count, "like", "likes")}</p>;

/**
 * Likes a post or a comment, or takes that back. `likes` is a new object after each read. `name` begins with "Like", and the button
 * keeps it when it is pressed, because a screen reader says that by itself.
 */
export function LikeButton({ item, name, likes, sender, onChanged }: { item: FeedItem; name: string; likes: Likes; sender: FeedSender; /** All is read again. */ onChanged: () => void }) {
  /** What the last press did, until a newer read says it. */
  const [told, setTold] = useState<Likes & { of: Likes } | null>(null);
  const [problem, setProblem] = useState<{ of: Likes; message: string } | null>(null);
  const presses = useRef(0), newest = useRef(likes);
  useEffect(() => { newest.current = likes; }, [likes]);
  const { mine, count } = told?.of === likes ? told : likes;
  // The second half of a double tap doesn't take back what the first half did.
  const settledPress = useSettledPress(mine);

  async function press() {
    if (sender.busy) return;
    setProblem(null);
    // A like counts once however often it is sent. So each press is a command of its own, and never gets the answer to an older one.
    const slot = `like:${item.id}:${presses.current += 1}`;
    const outcome = await sender.send(slot, { kind: mine ? "unlike" : "like", item });
    if (!outcome) return;
    // The next read says how it stands, so nothing stays unknown.
    sender.settle(slot);
    if (outcome.ok) setTold({ of: newest.current, mine: !mine, count: Math.max(0, count + (mine ? -1 : 1)) });
    else setProblem({ of: newest.current, message: outcome.message });
    if (outcome.ok || outcome.maybe || outcome.code === "FEED_NOT_FOUND") onChanged();
  }
  return (
    <>
      {/* Not `disabled` while something is sent: the button would lose the focus. */}
      <PressButton size="sm" aria-pressed={mine} aria-label={name} aria-disabled={sender.busy || undefined} className="aria-pressed:[background:var(--t-mark)] aria-pressed:text-on-inverse" onClickCapture={settledPress} onClick={() => void press()}>
        {mine ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}Like
      </PressButton>
      <LikeCount count={count} />
      {problem?.of === likes ? <p role="alert" className={`w-full ${RISK_NOTICE}`}>{problem.message}</p> : null}
    </>
  );
}
