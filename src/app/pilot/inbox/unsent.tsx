"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";

import { onUnsentChange, unsentPlaces } from "./chat/outbox";
import { useKeptFromLoss } from "./chat/use-outbox";

/** The way back to messages that are not settled. They go out only while their chat is open, and some wait for the person's word. */
export function Unsent({ accountId }: { accountId: string }) {
  const [places, setPlaces] = useState(() => unsentPlaces(accountId));
  // The answer to one that was just sent can come after its page was left.
  useEffect(() => onUnsentChange(() => setPlaces(unsentPlaces(accountId))), [accountId]);
  useKeptFromLoss(places.length > 0);
  if (places.length === 0) return null;
  const isOne = places.length === 1;
  const words = places.some(({ asks }) => asks)
    ? isOne ? "A message of yours waits for you. Open its chat to see why." : `Messages in ${places.length} chats are not settled. Open each to see why.`
    : isOne ? "We can’t tell yet if a message of yours arrived. We keep trying while its chat is open."
      : `We can’t tell yet if your messages in ${places.length} chats arrived. We keep trying while their chat is open.`;
  return (
    <div className="mb-md grid justify-items-start gap-sm">
      <p className="text-control">{words}</p>
      {places.map(({ place }, index) => <Link key={place} href={`/pilot/inbox/chat?${place}`} className={SECONDARY_LINK}>{isOne ? "Open that chat" : `Open chat ${index + 1}`}</Link>)}
    </div>
  );
}
