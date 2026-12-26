"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { chatIdSchema, type Chat } from "@/domains/pilot/inbox/port";

import { SignedInOnly } from "../../safety/signed-in-only";
import inbox from "../inbox.module.css";
import { nameOf } from "../inbox-words";
import { stops, Stopped } from "../stopped";
import styles from "./chat.module.css";
import { MessageList } from "./message-list";
import { useChat } from "./use-chat";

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
      <p className="text-control">We can’t find that chat. You may have left it, or it isn’t there any more.</p>
      <Link href={LIST} className={SECONDARY_LINK}>Open your inbox</Link>
    </div>
  );
}

function Open({ chatId, accountId, check }: { chatId: string; accountId: string; check: unknown }) {
  const { held, gone, task, problem, again, older } = useChat(chatId, accountId, check);

  if (problem && stops(problem)) return <Stopped refused={problem} />;
  if (held === null && problem?.code === "INBOX_NOT_FOUND") return <NoChat />;
  const failed = problem && (held === null || problem.task !== "older") ? (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}{held ? " What you see here may be old." : ""}</p>
      <PressButton onClick={() => void again()}>Try again</PressButton>
    </div>
  ) : null;
  if (held === null) return <div className={styles.chat}>{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</div>;

  const { chat } = held;
  const name = nameOf(chat.other);
  const stands = gone ? "This chat isn’t there any more. What you see stays until you close the page."
    : chat.state === "closed" && held.messages.length === 0 ? "You can’t write in this chat now." : STANDS[chat.state];
  const foot = (
    <>
      {failed}
      {stands ? <p role="status" className="text-control text-ink-soft">{stands}</p> : null}
    </>
  );
  return (
    <div className={styles.chat}>
      <h2 className={styles.name}>
        {chat.other.state === "member"
          ? <Link href={`/pilot/people?id=${chat.other.memberId}`} prefetch={false} className={`${styles.person} focus-ring`}><bdi>{name}</bdi> <span className={styles.handle}>@{chat.other.handle}</span></Link> : name}
      </h2>
      <MessageList held={held} name={name} gone={gone} isReadingOlder={task === "older"} older={older} olderProblem={problem?.task === "older" ? problem.words : null} foot={foot} />
    </div>
  );
}
