"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { chatIdSchema, type Chat } from "@/domains/pilot/inbox/port";

import { useSettledPress } from "../../safety/settled-press";
import { SignedInOnly } from "../../safety/signed-in-only";
import inbox from "../inbox.module.css";
import { nameOf } from "../inbox-words";
import { onceClosed } from "../once-closed";
import { RequestAnswer } from "../request-answer";
import { stops, Stopped } from "../stopped";
import { useWhileHere } from "../use-inbox-command";
import { AboutChat } from "./about-chat";
import styles from "./chat.module.css";
import { MessageList } from "./message-list";
import { useChat } from "./use-chat";
import { useGoingOn } from "./use-going-on";
import { useSeen } from "./use-seen";

const LIST = "/pilot/inbox";
const STANDS: Record<Chat["state"], string | null> = {
  open: null,
  waiting: "They haven’t answered yet.",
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
      <p data-heading tabIndex={-1} className="text-control focus-ring">We can’t find that chat. You may have left it, or it isn’t there any more.</p>
      <Link href={LIST} className={SECONDARY_LINK}>Open your inbox</Link>
    </div>
  );
}

function Open({ chatId, accountId, check }: { chatId: string; accountId: string; check: unknown }) {
  const { page, around, retry, goOnAfter } = useGoingOn();
  const { held, gone, task, problem, again, older, removed } = useChat(chatId, accountId, check, () => page.current?.querySelector("dialog[open]") != null);
  const router = useRouter();
  const whileHere = useWhileHere();
  const leaveTo = (list: string) => whileHere(() => router.replace(list));
  /** The same after an answer that may be slow. A sheet that was opened since would go too, with what is typed in it. */
  const answeredSo = (list: string) => {
    const sheet = page.current?.querySelector<HTMLDialogElement>("dialog[open]");
    if (!sheet) return leaveTo(list);
    onceClosed(sheet, () => leaveTo(list));
  };
  // A chat that is read again by itself can put another button under the finger.
  const settledPress = useSettledPress(`${held?.chat.state} ${held?.messages.at(-1)?.messageId} ${gone} ${problem?.words}`);
  const onEnd = useSeen(gone ? null : held, accountId);
  /** Why a no changed nothing. The answer that shows the open chat takes the question away, with what it said. */
  const [said, setSaid] = useState("");
  const readAgain = () => void goOnAfter(again());

  /** The first message was taken back before an answer. */
  const isTakenBack = held?.chat.state === "waiting" && held.next === null && held.messages.every((message) => !message.mine || message.state === "removed");

  if (problem && stops(problem)) return <Stopped refused={problem} />;
  if (held === null && problem?.code === "INBOX_NOT_FOUND") return <div {...around} className={styles.chat}><NoChat /></div>;
  const failed = problem && (held === null || problem.task !== "older") ? (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}{held ? " What you see here may be old." : ""}</p>
      <PressButton ref={retry} onClick={readAgain}>Try again</PressButton>
    </div>
  ) : null;
  if (held === null) return <div {...around} className={styles.chat}>{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</div>;

  const { chat } = held;
  const name = nameOf(chat.other);
  const stands = gone ? "This chat isn’t there any more. What you see stays until you close the page, so you can still report a message."
    : isTakenBack ? null : chat.state === "closed" && held.messages.length === 0 ? "You can’t write in this chat now." : STANDS[chat.state];
  const foot = (
    <>
      {failed}
      {said && chat.state === "open" && !gone ? <p role="status" className="text-control text-ink-soft">{said}</p> : null}
      {stands ? <p role="status" className="text-control text-ink-soft">{stands}</p> : null}
      {chat.state === "request" && !gone
        ? <div className={styles.answer}><RequestAnswer chatId={chatId} accountId={accountId} name={name}
            onYes={readAgain} onNo={() => answeredSo(`${LIST}?view=requests`)} onMissing={(why, isOpen) => { setSaid(isOpen ? why : ""); readAgain(); }} /></div> : null}
    </>
  );
  return (
    <div {...around} className={styles.chat} onClickCapture={settledPress}>
      <AboutChat chat={chat} accountId={accountId} gone={gone} isTakenBack={isTakenBack} onLeft={() => answeredSo(LIST)} onBlocked={() => leaveTo(LIST)} />
      <MessageList held={held} accountId={accountId} name={name} gone={gone} isReadingOlder={task === "older"} older={older} olderProblem={problem?.task === "older" ? problem.words : null}
        onDeleted={(messageId) => { removed(messageId); void again(); }} onEnd={onEnd} foot={foot} />
    </div>
  );
}
