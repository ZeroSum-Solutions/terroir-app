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
  /** A yes without a clear answer. When a later read has no such request any more, that says what became of it. */
  const [unsure, setUnsure] = useState<string | null>(null);
  const isSettled = unsure !== null && rows !== null && !rows.some((row) => rowId(row) === unsure);
  /** What the reader asked for is read, with the first row that it brought. */
  const [came, setCame] = useState<{ task: "all" | "older"; first: string | null } | null>(null);
  /** A row has just gone by the reader's own hand. */
  const [left, setLeft] = useState<object | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const older = useRef<HTMLButtonElement>(null);
  // A list that is read again by itself can put another chat under the finger.
  const settledPress = useSettledPress(`${rows?.map(rowId)} ${problem?.words} ${said}`);

  // The button that was pressed may be gone, so the reader goes on at the first row it brought, or at what they can press now.
  useEffect(() => {
    if (came === null || !focusIsFree(older.current)) return;
    const row = (which: string) => items.current?.querySelector<HTMLElement>(which);
    const place = (came.first === null ? null : row(`[data-row="${CSS.escape(came.first)}"]`)) ?? retry.current ?? (came.task === "older" ? older.current : null) ?? row("[data-row]") ?? status.current;
    // The way to try again stands below its problem, which may be lower than the button was.
    place?.focus({ preventScroll: place !== retry.current });
  }, [came]);
  // Once the sheet that it went through has closed: nothing behind an open one takes the focus.
  useEffect(() => { if (left !== null) status.current?.focus(); }, [left]);
  useEffect(() => { if (isSettled && focusIsFree(null)) status.current?.focus(); }, [isSettled]);

  async function readOn(asked: "all" | "older") {
    const first = await read(asked);
    setCame({ task: asked, first: first && rowId(first) });
  }

  function answered(chatId: string, words: string) {
    const stayed = focusIsFree(items.current?.querySelector(`[data-row="${CSS.escape(chatId)}"]`));
    setSaid(words);
    drop(chatId);
    onAnswered();
    if (stayed) setLeft({});
  }

  function opened(chatId: string) {
    if (!isHeld()) return router.push(chatHref(chatId));
    // Going there would take away the sheet, and what is typed in it. Its own row stays until it is closed.
    const words = "You said yes. The chat is with your chats now.";
    if (items.current?.querySelector(`[data-row="${CSS.escape(chatId)}"] dialog[open]`)) setSaid(words);
    else answered(chatId, words);
  }

  // The counts say the same in place of the whole page, as soon as they are answered.
  if (problem && stops(problem)) return <Stopped refused={problem} />;
  const words = WORDS[view];
  // Where the button for them was, which may be far below.
  const isAtFoot = more && problem?.task === "older";
  const failed = problem ? (
    <div className={`${isAtFoot ? "mt-md" : "mb-md"} grid justify-items-start gap-sm`}>
      <p role="alert" className={`${styles.problem} text-control`}>{problem.words}{rows?.length ? " What you see here may be old." : ""}</p>
      <PressButton ref={retry} onClick={() => void readOn(problem.task === "older" ? "older" : "all")}>Try again</PressButton>
    </div>
  ) : null;
  return (
    <section aria-label={words.title} onClickCapture={settledPress}>
      {view === "requests" && rows?.length ? <p className="mb-sm text-control text-ink-soft">These people wrote to you and wait for your yes. They can’t see if you have read it.</p> : null}
      <p ref={status} role="status" tabIndex={-1} className="mb-sm text-control focus-ring empty:mb-0">{said || (isSettled ? "That request isn’t waiting any more. If your yes was saved, the chat is with your chats." : rows === null && task !== null ? "Loading…" : "")}</p>
      {isAtFoot ? null : failed}
      {rows?.length ? (
        <ul ref={items} className={view === "requests" ? styles.requests : styles.chats}>
          {rows.map((row) => (
            <li key={rowId(row)} data-row={rowId(row)} tabIndex={-1} className="focus-ring">
              {"noticeId" in row ? <NoticeLink row={row} isNew={row.isNew || fresh.has(row.noticeId)} /> : view === "chats" ? <ChatLink row={row} /> : <RequestCard row={row} accountId={accountId} onYes={() => whileHere(() => opened(row.chatId))}
                onUnsure={() => setUnsure(row.chatId)} onGone={(why) => answered(row.chatId, why)} />}
            </li>
          ))}
        </ul>
      ) : rows && !more ? <p className="text-control">{words.empty}</p> : null}
      {isAtFoot ? failed : more ? <PressButton ref={older} className="mt-md" busy={task === "older"} disabled={task !== null} onClick={() => void readOn("older")}>{words.older}</PressButton> : null}
    </section>
  );
}

function ChatLink({ row }: { row: ChatRow }) {
  // Nobody has anything to answer once the first message was taken back.
  const state = row.state === "waiting" && row.last?.state === "removed" ? null : STATE_WORDS[row.state];
  return (
    <Link href={chatHref(row.chatId)} prefetch={false} className={`${styles.chat} focus-ring`}>
      <span className={styles.chatHead}>
        <bdi className={styles.name}>{nameOf(row.other)}</bdi>
        <span className={styles.time}>{when(row.at)}</span>
      </span>
      <span className={styles.chatLine}>
        <span className={styles.last} data-unread={row.unread > 0 || undefined}>{row.last?.mine && row.last.state === "shown" ? "You: " : null}<bdi>{lastLine(row)}</bdi></span>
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
