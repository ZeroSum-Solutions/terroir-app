"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";

import type { PersonPanelProps } from "../shell/person-panels";
import { readInbox } from "./inbox-api";
import { chatHref, writeHref } from "./inbox-words";

/** The way to write to this person, or to the chat with them. Nothing for a visitor, on one's own page, and where there is no way. */
export function PersonPanel({ memberId, isMe, accountId }: PersonPanelProps) {
  return isMe || accountId === null ? null : <Write memberId={memberId} accountId={accountId} />;
}

function Write({ memberId, accountId }: { memberId: string; accountId: string }) {
  const [way, setWay] = useState<{ href: string; label: string } | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    void readInbox({ view: "with", id: memberId }, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      if (sent.ok && sent.value.chatId !== null) setWay({ href: chatHref(sent.value.chatId), label: "Open your chat" });
      // Without an answer the page behind the link asks again, and says what is wrong.
      else setWay(sent.ok || sent.code === "unknown" ? { href: writeHref(memberId), label: "Write a message" } : null);
    }, () => undefined);
    return () => stop.abort();
  }, [memberId, accountId]);
  return way && <Link href={way.href} prefetch={false} className={`${SECONDARY_LINK} justify-self-start`}>{way.label}</Link>;
}
