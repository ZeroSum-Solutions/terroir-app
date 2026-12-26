"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { focusIsFree } from "../safety/free-focus";
import { useSettledPress } from "../safety/settled-press";
import styles from "./inbox.module.css";
import { chatHref, countWords, lastLine, nameOf, STATE_WORDS, when, type ChatRow } from "./inbox-words";
import { noticeWords, type NoticeRow } from "./notice-words";
import { RequestCard } from "./request-card";
import { stops, Stopped } from "./stopped";
import { useWhileHere } from "./use-inbox-command";
import { rowId, useInboxList, type ListView } from "./use-inbox-list";
import { useNoticesSeen } from "./use-notices-seen";

const WORDS = {
  chats: { title: "Chats", empty: "No chats yet. When you write to somebody, or say yes to a request, the chat is here.", older: "Show earlier chats" },
  requests: { title: "Requests", empty: "No requests. When somebody you don’t follow writes to you, their first message waits here.", older: "Show earlier requests" },
  notices: { title: "Notices", empty: "No notices. When somebody follows you, answers you or invites you, it says so here.", older: "Show earlier notices" },
} as const satisfies Record<ListView, { title: string; empty: string; older: string }>;

/** The reader's chats, their requests with the answer beside each, or their notices. */
export function ChatList({ view, accountId, check, onAnswered }: { view: ListView; accountId: string; check: unknown; /** Something here waits no more. */ onAnswered: () => void }) {
  const items = useRef<HTMLUListElement>(null);
  const isHeld = () => items.current?.querySelector("dialog[open]") != null;
  const { rows, more, task, problem, read, drop } = useInboxList(view, accountId, check, isHeld);
  const fresh = useNoticesSeen(rows, accountId, onAnswered);
  const router = useRouter();
  // Here and not in the card, which a read may take away while its answer is on the way.
  const whileHere = useWhileHere();
  const [said, setSaid] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const older = useRef<HTMLButtonElement>(null);
  // A list that is read again by itself can put another chat under the finger.
  const settledPress = useSettledPress(`${rows?.map(rowId)} ${problem?.words} ${said}`);

  // The button that was pressed may be gone, so the reader goes on at the first row it brought.
  useEffect(() => {
    if (target === null) return;
    if (focusIsFree(older.current)) items.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(target)}"]`)?.focus({ preventScroll: true });
    queueMicrotask(() => setTarget(null));
  }, [target]);

  async function readOlder() {
    const first = await read("older");
    if (first) setTarget(rowId(first));
  }

  function answered(chatId: string, words: string) {
    const stayed = focusIsFree(items.current?.querySelector(`[data-row="${CSS.escape(chatId)}"]`));
    setSaid(words);
    drop(chatId);
    onAnswered();
    if (stayed) status.current?.focus();
  }

  // The counts say the same in place of the whole page, as soon as they are answered.
  if (problem && stops(problem)) return <Stopped refused={problem} />;
  const words = WORDS[view];
  return (
    <section aria-label={words.title} onClickCapture={settledPress}>
      {view === "requests" && rows?.length ? <p className="mb-sm text-control text-ink-soft">These people wrote to you and wait for your yes. They can’t see if you have read it.</p> : null}
      <p ref={status} role="status" tabIndex={-1} className="mb-sm text-control focus-ring empty:mb-0">{said || (rows === null && task !== null ? "Loading…" : "")}</p>
      {problem ? (
        <div className="mb-md grid justify-items-start gap-sm">
          <p role="alert" className={`${styles.problem} text-control`}>{problem.words}{rows?.length ? " What you see here may be old." : ""}</p>
          <PressButton onClick={() => void (problem.task === "older" ? readOlder() : read("all"))}>Try again</PressButton>
        </div>
      ) : null}
      {rows?.length ? (
        <ul ref={items} className={view === "requests" ? styles.requests : styles.chats}>
          {rows.map((row) => (
            <li key={rowId(row)} data-row={rowId(row)} tabIndex={-1} className="focus-ring">
              {"noticeId" in row ? <NoticeLink row={row} isNew={row.isNew || fresh.has(row.noticeId)} /> : view === "chats" ? <ChatLink row={row} /> : <RequestCard row={row} accountId={accountId} onYes={() => whileHere(() => router.push(chatHref(row.chatId)))} onGone={(why) => answered(row.chatId, why)} />}
            </li>
          ))}
        </ul>
      ) : rows && !more ? <p className="text-control">{words.empty}</p> : null}
      {more && problem?.task !== "older" ? <PressButton ref={older} className="mt-md" busy={task === "older"} disabled={task !== null} onClick={() => void readOlder()}>{words.older}</PressButton> : null}
    </section>
  );
}

function ChatLink({ row }: { row: ChatRow }) {
  const state = STATE_WORDS[row.state];
  return (
    <Link href={chatHref(row.chatId)} prefetch={false} className={`${styles.chat} focus-ring`}>
      <span className={styles.chatHead}>
        <bdi className={styles.name}>{nameOf(row.other)}</bdi>
        <span className={styles.time}>{when(row.at)}</span>
      </span>
      <span className={styles.chatLine}>
        <bdi className={styles.last} data-unread={row.unread > 0 || undefined}>{lastLine(row)}</bdi>
        {row.unread > 0 ? <span className={styles.count}>{countWords(row.unread)}<span className="sr-only"> new</span></span> : null}
      </span>
      {state ? <span className={styles.state}>{state}</span> : null}
    </Link>
  );
}

function NoticeLink({ row, isNew }: { row: NoticeRow; isNew: boolean }) {
  const { name, words, href } = noticeWords(row);
  return (
    <Link href={href} prefetch={false} className={`${styles.chat} focus-ring`}>
      <span className={styles.notice} data-unread={isNew || undefined}>{isNew ? <span className="sr-only">New: </span> : null}{name !== null ? <><bdi>{name}</bdi> {words}</> : words}</span>
      <span className={styles.time}>{when(row.at)}</span>
    </Link>
  );
}
