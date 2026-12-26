"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { chatIdSchema, type Chat } from "@/domains/pilot/inbox/port";

import { useSettledPress } from "../../safety/settled-press";
import { SignedInOnly } from "../../safety/signed-in-only";
import { sendInbox } from "../inbox-api";
import inbox from "../inbox.module.css";
import { nameOf } from "../inbox-words";
import { RequestAnswer } from "../request-answer";
import { stops, Stopped } from "../stopped";
import { AboutChat } from "./about-chat";
import styles from "./chat.module.css";
import type { HeldChat } from "./held-chat";
import { MessageList } from "./message-list";
import { useChat } from "./use-chat";

const LIST = "/pilot/inbox";
const STANDS: Record<Chat["state"], string | null> = {
  open: null,
  waiting: "They haven’t answered yet. You can write again once they do.",
  request: "This is a request. They can’t see if you have read this.",
  closed: "You can read this chat, but you can’t write in it now.",
};

/** One chat of the signed-in person, by the id in the address. */
export function ChatScreen() {
  const id = chatIdSchema.safeParse(useSearchParams().get("id")).data;
  if (id === undefined) return <NoChat />;
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => <Open key={`${accountId} ${id}`} chatId={id} accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}

function NoChat() {
  return (
    <div className="grid justify-items-start gap-md">
      <p className="text-control">We can’t find that chat. You may have left it, or it isn’t there any more.</p>
      <Link href={LIST} className={SECONDARY_LINK}>Open your inbox</Link>
    </div>
  );
}

/** Tells the server how far the reader has seen, once the newest message is on the screen of a tab that is shown. */
function useSeen(held: HeldChat | null, accountId: string, isAtEnd: boolean) {
  const told = useRef<string | null>(null);
  const [chatId, unread, newest] = [held?.chat.chatId, held?.chat.unread ?? 0, held?.messages.at(-1)?.messageId];
  useEffect(() => {
    if (!isAtEnd || document.hidden || unread === 0 || !chatId || !newest || told.current === newest) return;
    told.current = newest;
    const command = { kind: "seen", chatId, messageId: newest } as const;
    void sendInbox({ version: 1, accountId, operationKey: crypto.randomUUID(), command }).then((sent) => {
      // Told again with the next read.
      if (!sent.ok) told.current = null;
    });
  }, [held, accountId, isAtEnd, chatId, unread, newest]);
}

function Open({ chatId, accountId, check }: { chatId: string; accountId: string; check: unknown }) {
  const { held, gone, task, problem, again, older } = useChat(chatId, accountId, check);
  const [isAtEnd, setIsAtEnd] = useState(false);
  const router = useRouter();
  // A chat that is read again by itself can put another button under the finger.
  const settledPress = useSettledPress(`${held?.chat.state} ${held?.messages.at(-1)?.messageId} ${gone} ${problem?.words}`);
  useSeen(gone ? null : held, accountId, isAtEnd);

  if (problem && stops(problem)) return <Stopped refused={problem} />;
  if (problem?.code === "INBOX_NOT_FOUND" && held === null) return <NoChat />;
  const failed = problem ? (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}{held ? " What you see here may be old." : ""}</p>
      <PressButton onClick={() => void again()}>Try again</PressButton>
    </div>
  ) : null;
  if (held === null) return failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>;

  const { chat } = held;
  const name = nameOf(chat.other);
  const stands = gone ? "This chat isn’t there any more. What you see stays until you close the page, so you can still report a message." : STANDS[chat.state];
  return (
    <div className={styles.chat} onClickCapture={settledPress}>
      <AboutChat chat={chat} accountId={accountId} gone={gone} onLeft={() => router.replace(LIST)} />
      <MessageList held={held} accountId={accountId} name={name} isReadingOlder={task === "older"} older={older} onDeleted={() => void again()} onEnd={setIsAtEnd} />
      {failed}
      {stands ? <p role="status" className="text-control text-ink-soft">{stands}</p> : null}
      {chat.state === "request" && !gone
        ? <div className={styles.answer}><RequestAnswer chatId={chatId} accountId={accountId} name={name} onYes={() => void again()} onGone={() => router.replace(`${LIST}?view=requests`)} /></div> : null}
    </div>
  );
}
