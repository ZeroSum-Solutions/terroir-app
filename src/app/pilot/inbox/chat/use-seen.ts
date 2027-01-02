"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { sendInbox } from "../inbox-api";
import { answeredBy, type HeldChat } from "./held-chat";

/**
 * Tells the server how far the reader has seen, once the newest message is on the screen of a tab that is shown. The answer is
 * what the list of messages calls when its end comes on the screen or leaves it.
 *
 * A message that was removed isn't one: a producer's answers come back with a page that a moderator had hidden, and are still new then.
 *
 * It doesn't ask whether something is unread: nothing ever is from somebody the reader has muted, and that person would notice
 * that their messages are answered and never seen. A request says nothing: they can't see if it was read.
 */
export function useSeen(held: HeldChat | null, accountId: string): (isAtEnd: boolean) => void {
  const [isAtEnd, setIsAtEnd] = useState(false);
  /** The same at this moment. A message that came below the screen is drawn before the state above is. */
  const now = useRef(false);
  const told = useRef<string | null>(null);
  const chatId = held?.chat.state === "request" ? undefined : held?.chat.chatId;
  const newest = held?.messages.findLast((message) => !message.mine && message.state === "shown" && answeredBy(held, message) === null)?.messageId;
  useEffect(() => {
    if (!isAtEnd || !now.current || document.hidden || !chatId || !newest || told.current === newest) return;
    told.current = newest;
    const command = { kind: "seen", chatId, messageId: newest } as const;
    void sendInbox({ version: 1, accountId, operationKey: crypto.randomUUID(), command }).then((sent) => {
      // Told again with the next read. A refusal stays one for this message.
      if (!sent.ok && sent.code === "unknown") told.current = null;
    });
  }, [held, accountId, isAtEnd, chatId, newest]);
  return useCallback((is: boolean) => {
    now.current = is;
    setIsAtEnd(is);
  }, []);
}
