"use client";

import Link from "next/link";
import { useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";

import { unsentPlaces } from "./chat/outbox";

/** The way back to messages that were not sent. They go out only while their chat is open. */
export function Unsent({ accountId }: { accountId: string }) {
  // Nothing on this page changes it.
  const [places] = useState(() => unsentPlaces(accountId));
  if (places.length === 0) return null;
  return (
    <div className="mb-md grid justify-items-start gap-sm">
      <p className="text-control">{places.length === 1 ? "A message of yours isn’t sent yet. It goes out while its chat is open." : `Messages in ${places.length} chats aren’t sent yet. They go out while their chat is open.`}</p>
      {places.map((place, index) => <Link key={place} href={`/pilot/inbox/chat?${place}`} className={SECONDARY_LINK}>{places.length === 1 ? "Open that chat" : `Open chat ${index + 1}`}</Link>)}
    </div>
  );
}
