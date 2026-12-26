"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { chatIdSchema, type Chat } from "@/domains/pilot/inbox/port";
import { memberIdSchema } from "@/domains/pilot/people/port";

import { useSettledPress } from "../../safety/settled-press";
import { SignedInOnly } from "../../safety/signed-in-only";
import { sendInbox } from "../inbox-api";
import inbox from "../inbox.module.css";
import { nameOf, writeHref } from "../inbox-words";
import { RequestAnswer } from "../request-answer";
import { stops, Stopped } from "../stopped";
import { AboutChat } from "./about-chat";
import styles from "./chat.module.css";
import { Composer } from "./composer";
import type { HeldChat } from "./held-chat";
import { MessageList } from "./message-list";
import { OutgoingList } from "./outgoing-list";
import { useChat } from "./use-chat";
import { useOutbox } from "./use-outbox";
import { WithPerson } from "./with-person";

const LIST = "/pilot/inbox";
const STANDS: Record<Chat["state"], string | null> = {
  open: null,
  waiting: "They haven’t answered yet. You can write again once they do.",
  request: "This is a request. They can’t see if you have read this.",
  closed: "You can read this chat, but you can’t write in it now.",
};

/** One chat of the signed-in person, by the id in the address, or a first message to the person in the address. */
export function ChatScreen() {
  const asked = useSearchParams();
  const id = chatIdSchema.safeParse(asked.get("id")).data;
  const memberId = memberIdSchema.safeParse(asked.get("with")).data;
  if (id === undefined && memberId === undefined) return <NoChat />;
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => (id !== undefined ? <Open key={`${accountId} ${id}`} chatId={id} accountId={accountId} check={check} />
        : <WithPerson key={`${accountId} ${memberId}`} memberId={memberId!} accountId={accountId} check={check} />)}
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
  const { held, gone, task, problem, again, older, newest } = useChat(chatId, accountId, check);
  const outbox = useOutbox(accountId, chatId, () => void newest());
  const [isAtEnd, setIsAtEnd] = useState(false);
  const router = useRouter();
  // A chat that is read again by itself can put another button under the finger. The place to write keeps its own place, and a
  // press on Send must not be lost.
  const settledPress = useSettledPress(`${held?.chat.state} ${held?.messages.at(-1)?.messageId} ${gone} ${problem?.words}`);
  useSeen(gone ? null : held, accountId, isAtEnd);
  const { shown, entries } = outbox;
  useEffect(() => { shown(held?.messages.map(({ messageId }) => messageId) ?? []); }, [shown, held, entries]);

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
  // Whoever takes back their first message before an answer may write another one.
  const tookBack = chat.state === "waiting" && held.next === null && held.messages.every((message) => !message.mine || message.state === "removed");
  const mode = gone || entries.some(({ sentAs }) => tookBack && sentAs === null) ? null : chat.state === "open" ? "at_once" : tookBack ? "as_request" : null;
  const stands = gone ? "This chat isn’t there any more. What you see stays until you close the page, so you can still report a message." : STANDS[chat.state];
  const foot = (
    <>
      {failed}
      {stands && mode === null ? <p role="status" className="text-control text-ink-soft">{stands}</p> : null}
      {chat.state === "closed" && !gone && chat.other.state === "member" ? <Link href={writeHref(chat.other.memberId)} className={`${SECONDARY_LINK} justify-self-start`}>Write to them again</Link> : null}
      {chat.state === "request" && !gone
        ? <div className={styles.answer}><RequestAnswer chatId={chatId} accountId={accountId} name={name} onYes={() => void again()} onGone={() => router.replace(`${LIST}?view=requests`)} /></div> : null}
    </>
  );
  return (
    <div className={styles.chat} onClickCapture={(event) => { if (!(event.target as Element).closest("form")) settledPress(event); }}>
      <AboutChat chat={chat} accountId={accountId} gone={gone} onLeft={() => router.replace(LIST)} />
      <MessageList held={held} accountId={accountId} name={name} isReadingOlder={task === "older"} older={older} onDeleted={() => void again()} onEnd={setIsAtEnd} onTheirWay={entries.length}
        foot={foot} dock={mode ? <Composer mode={mode} name={name} accountId={accountId} to={{ kind: "chat", chatId }} draft={outbox.draft} write={outbox.write} post={outbox.post} /> : null}>
        <OutgoingList {...outbox} />
      </MessageList>
    </div>
  );
}
