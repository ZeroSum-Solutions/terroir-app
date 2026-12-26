"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { focusIsFree } from "../safety/free-focus";
import { useSettledPress } from "../safety/settled-press";
import styles from "./inbox.module.css";
import { chatHref, countWords, lastLine, nameOf, STATE_WORDS, when, type ChatRow } from "./inbox-words";
import { noticeWords, type NoticeRow } from "./notice-words";
import { stops, Stopped } from "./stopped";
import { useFocusKept } from "./use-focus-kept";
import { rowId, useInboxList, type ListView } from "./use-inbox-list";
import { useNoticesSeen } from "./use-notices-seen";

const WORDS = {
  chats: { title: "Chats", empty: "No chats yet. When you write to somebody, or say yes to a request, the chat is here.", older: "Show earlier chats" },
  notices: { title: "Notices", empty: "No notices. When somebody follows you, answers you or invites you, it says so here.", older: "Show earlier notices" },
} as const satisfies Record<ListView, { title: string; empty: string; older: string }>;

/** The reader's chats or their notices. */
export function ChatList({ view, accountId, check, onSeen }: { view: ListView; accountId: string; check: unknown; /** They have seen what was new here. */ onSeen: () => void }) {
  const page = useRef<HTMLElement>(null);
  const items = useRef<HTMLUListElement>(null);
  const { rows, more, task, problem, read } = useInboxList(view, accountId, check);
  const fresh = useNoticesSeen(rows, accountId, onSeen);
  /** What the reader asked for is read, with the first row that it brought. */
  const [came, setCame] = useState<{ task: "all" | "older"; first: string | null } | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const older = useRef<HTMLButtonElement>(null);
  // A list that is read again by itself can put another chat under the finger.
  const settledPress = useSettledPress(`${rows?.map(rowId)} ${problem?.words}`);

  // The button that was pressed may be gone, so the reader goes on at the first row it brought, or at what they can press now.
  useEffect(() => {
    if (came === null || !focusIsFree(older.current)) return;
    const row = (which: string) => items.current?.querySelector<HTMLElement>(which);
    const place = (came.first === null ? null : row(`[data-row="${CSS.escape(came.first)}"]`)) ?? retry.current ?? (came.task === "older" ? older.current : null) ?? row("[data-row]") ?? status.current;
    // The way to try again stands below its problem, which may be lower than the button was.
    place?.focus({ preventScroll: place !== retry.current });
  }, [came]);
  // What has the focus can also go with a read that nobody asked for: a problem that has passed, or the row itself.
  const { around, asked } = useFocusKept(page, "[data-row], [data-foot]", (part) => {
    const all = items.current?.querySelectorAll<HTMLElement>("[data-row]");
    // The button for more rests while the whole list is read, and takes no focus then.
    const foot = part?.matches("[data-foot]") ? (older.current?.disabled ? null : older.current) ?? all?.[all.length - 1] : null;
    (foot ?? all?.[0] ?? retry.current ?? status.current)?.focus({ preventScroll: true });
  });
  async function readOn(task: "all" | "older") {
    const first = await asked(read(task));
    setCame({ task, first: first && rowId(first) });
  }

  // The counts say the same in place of the whole page, as soon as they are answered.
  if (problem && stops(problem)) return <Stopped refused={problem} />;
  const words = WORDS[view];
  // Where the button for them was, which may be far below.
  const isAtFoot = more && problem?.task === "older";
  const failed = problem ? (
    <div data-foot={isAtFoot || undefined} className={`${isAtFoot ? "mt-md" : "mb-md"} grid justify-items-start gap-sm`}>
      <p role="alert" className={`${styles.problem} text-control`}>{problem.words}{rows?.length ? " What you see here may be old." : ""}</p>
      <PressButton ref={retry} onClick={() => void readOn(problem.task === "older" ? "older" : "all")}>Try again</PressButton>
    </div>
  ) : null;
  return (
    <section {...around} aria-label={words.title} onClickCapture={settledPress}>
      <p ref={status} role="status" tabIndex={-1} className="mb-sm text-control focus-ring empty:mb-0">{rows === null && task !== null ? "Loading…" : ""}</p>
      {isAtFoot ? null : failed}
      {rows?.length ? (
        <ul ref={items} className={styles.chats}>
          {rows.map((row) => (
            <li key={rowId(row)} data-row={rowId(row)} tabIndex={-1} className="focus-ring">
              {"noticeId" in row ? <NoticeLink row={row} isNew={row.isNew || fresh.has(row.noticeId)} /> : <ChatLink row={row} />}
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
