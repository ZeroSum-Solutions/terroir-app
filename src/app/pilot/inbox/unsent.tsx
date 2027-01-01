"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";

import { onUnsentChange, unsentPlaces } from "./chat/outbox";
import { useKeptFromLoss } from "./chat/use-outbox";

const SHOWN = 24;
function shortened(words: string): string {
  const letters = [...words.replace(/\s+/g, " ")];
  return letters.length > SHOWN ? `${letters.slice(0, SHOWN).join("").trimEnd()}…` : letters.join("");
}

/** The way back to messages that are not settled. They go out only while their chat is open, and some wait for the person's word. */
export function Unsent({ accountId, isOff = false, onMoved }: { accountId: string; /** The account is turned off, so nothing goes out now. */ isOff?: boolean; /** What stands below has just moved. */ onMoved: () => void }) {
  const [places, setPlaces] = useState(() => unsentPlaces(accountId));
  // The answer to one that was just sent can come after its page was left.
  useEffect(() => onUnsentChange(() => setPlaces(unsentPlaces(accountId))), [accountId]);
  // An answer that changes nothing here moves nothing either.
  const shown = JSON.stringify(places);
  useLayoutEffect(() => { onMoved(); }, [onMoved, shown]);
  useKeptFromLoss(places.length > 0);
  if (places.length === 0) return null;
  const isOne = places.length === 1;
  const all = new Set(places.map(({ how }) => how));
  const words = isOff || all.has("asks") || all.size > 1
    ? isOne ? "A message of yours waits for you. Open its chat to see why." : `Messages in ${places.length} chats are not settled. Open each to see why.`
    : all.has("untried") ? isOne ? "A message of yours isn’t sent yet. It goes out while its chat is open." : `Messages in ${places.length} chats aren’t sent yet. They go out while their chat is open.`
      : isOne ? "We can’t tell yet if a message of yours arrived. We keep trying while its chat is open."
        : `We can’t tell yet if your messages in ${places.length} chats arrived. We keep trying while their chat is open.`;
  return (
    <div className="mb-md grid justify-items-start gap-sm">
      <p className="text-control">{words}</p>
      {places.map(({ place, words: own }) => (
        <Link key={place} href={`/pilot/inbox/chat?${place}`} className={SECONDARY_LINK}>
          {/* Their own words tell the chats apart. A name may be hidden since. */}
          {isOne ? "Open that chat" : own === null ? "Open the chat with your photos" : <span>Open the chat with “<bdi>{shortened(own)}</bdi>”</span>}
        </Link>
      ))}
    </div>
  );
}
