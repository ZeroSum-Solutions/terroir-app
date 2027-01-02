"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { FollowTarget } from "@/domains/pilot/feed/port";
import { recheckAccount } from "@/lib/pilot/page-account";
import { RefusedLine, type Refused } from "../people/form-parts";
import { producerHref } from "../producers/producer-words";
import { useJustChanged, useSettledPress } from "../safety/settled-press";
import { useFeedCommand } from "./use-feed-command";

/** The page around finds out by itself who is here, and nothing below it says more about what was sent. */
const TOLD = { onSomeoneElse: recheckAccount, onUnknown: () => {} };
/** What the page's own answer says about the reader: a new object each time that the page is read, and never one made while drawing. */
type Relation = { iFollow: "no" | "yes" };

export type FollowButtonProps = {
  /** The producer's page. A person has a button of their own in `../people/follow-person`, and a wine is watched from its story. */
  target: FollowTarget;
  relation: Relation;
  /** The signed-in account the page was read for, or null for a visitor, who gets no button. */
  accountId: string | null;
  /** The page may say something else now, so read it again. */
  onChanged?: () => void;
};

/** Follows a producer, or ends that. It asks nothing before an end, because following again takes one press and nobody's yes. */
export function FollowButton({ accountId, ...rest }: FollowButtonProps) {
  // Nothing of one reader, or about one producer, stays for the next.
  return accountId === null ? null : <ButtonNow key={`${accountId} ${rest.target.id}`} accountId={accountId} {...rest} />;
}

function ButtonNow({ target, relation, accountId, onChanged = () => {} }: FollowButtonProps & { accountId: string }) {
  const sender = useFeedCommand(accountId, TOLD);
  /** What the last press did, until the page brings something newer. */
  const [told, setTold] = useState<Relation & { of: Relation } | null>(null);
  /** Why the last press failed. `of` is what the page had said when it was made. */
  const [refused, setRefused] = useState<Refused & { of: Relation; asked: Relation["iFollow"] } | null>(null);
  const [hasEnded, setHasEnded] = useState(false), presses = useRef(0), newest = useRef(relation);
  useEffect(() => { newest.current = relation; }, [relation]);
  const now = told?.of === relation ? told.iFollow : relation.iFollow, isSending = sender.sending !== null;
  // The page says what was asked for, also when it was read before the answer was lost. So it was saved, and there is nothing to try again.
  if (refused && refused.of !== relation && refused.asked === relation.iFollow) { setRefused(null); setHasEnded(refused.asked === "no"); }
  // A button that has just come, or become the other one, takes no press: the second half of a double tap or of a double Enter undoes nothing.
  const settledPress = useSettledPress(null), justChanged = useJustChanged(now);

  async function press() {
    if (sender.busy || justChanged()) return;
    const asked = now === "yes" ? "no" : "yes", of = relation;
    setRefused(null);
    setHasEnded(false);
    // To follow twice is to follow once. So each press is a command of its own, and never gets the answer to an older one.
    const slot = `follow:${presses.current += 1}`;
    const outcome = await sender.send(slot, { kind: asked === "yes" ? "follow" : "unfollow", target });
    if (!outcome) return;
    // The page says how it stands, so nothing stays unknown.
    sender.settle(slot);
    if (outcome.ok) { setTold({ of: newest.current, iFollow: asked }); setHasEnded(asked === "no"); }
    else setRefused({ of, asked, code: outcome.code, message: outcome.message });
    if (outcome.ok || outcome.maybe || outcome.code === "FEED_NOT_FOUND") onChanged();
  }
  return (
    <div role="group" aria-label="Follow this producer" className="grid justify-items-start gap-sm">
      {refused && !isSending ? <RefusedLine refused={refused} page={producerHref(target.id)} /> : null}
      <div className="flex flex-wrap items-center gap-sm">
        {/* Not `disabled` while it is sent: the button would lose the focus. */}
        <PressButton aria-disabled={isSending || undefined} onClickCapture={settledPress} onClick={() => void press()}>{isSending ? "Saving…" : now === "yes" ? "Unfollow" : "Follow"}</PressButton>
        <p role="status" className="text-control text-ink-soft">{isSending ? "" : now === "yes" ? "You follow this producer. Nobody else can see that." : hasEnded ? "You don't follow this producer any more." : ""}</p>
      </div>
    </div>
  );
}
