"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";

import { focusIsFree } from "../../safety/free-focus";
import { dayAndTime } from "../inbox-words";
import styles from "./chat.module.css";
import type { HeldChat } from "./held-chat";
import { MessageItem } from "./message-item";

export type MessageListProps = {
  held: HeldChat; accountId: string; /** The other person, in words. */ name: string;
  isReadingOlder: boolean; /** Reads them, and answers with what puts them on the page. */ older: () => Promise<(() => void) | null>;
  onDeleted: () => void;
  /** Whether the newest message is on the screen. */ onEnd: (isAtEnd: boolean) => void;
  /** The reader's own messages on their way, below the others, and how many. */ children?: ReactNode; onTheirWay?: number;
};

/**
 * The messages, oldest first. The page opens at the newest one and stays there while the reader is there. A reader further up
 * is never moved: a button says that something new came.
 */
export function MessageList({ held, accountId, name, isReadingOlder, older, onDeleted, onEnd, children, onTheirWay = 0 }: MessageListProps) {
  const { messages, next, seenByOther } = held;
  const list = useRef<HTMLOListElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const newest = messages.at(-1);
  const last = useRef<string | undefined>(undefined);
  const [unseen, setUnseen] = useState(0);
  const [said, setSaid] = useState("");

  const toEnd = () => end.current?.scrollIntoView({ block: "end" });

  useEffect(() => {
    const mark = end.current;
    if (!mark) return;
    const watch = new IntersectionObserver(([entry]) => {
      atEnd.current = entry.isIntersecting;
      if (entry.isIntersecting) setUnseen(0);
      onEnd(entry.isIntersecting);
    }, { rootMargin: "0px 0px 120px 0px" });
    watch.observe(mark);
    return () => watch.disconnect();
  }, [onEnd]);

  useLayoutEffect(() => {
    const before = last.current;
    last.current = newest?.messageId;
    if (newest === undefined || before === newest.messageId) return;
    const from = messages.findIndex(({ messageId }) => messageId === before);
    const came = before === undefined ? 0 : messages.slice(from + 1).filter(({ mine }) => !mine).length;
    if (atEnd.current || newest.mine) toEnd();
    else if (came > 0) queueMicrotask(() => setUnseen((count) => count + came));
    if (came > 0) queueMicrotask(() => setSaid(came === 1 ? `New message from ${name}` : `${came} new messages from ${name}`));
  }, [messages, newest, name]);

  // Somebody who sends a message goes to it.
  const before = useRef(onTheirWay);
  useLayoutEffect(() => {
    if (onTheirWay > before.current) toEnd();
    before.current = onTheirWay;
  }, [onTheirWay]);

  /** Puts them above what is being read, which stays where it is on the screen. */
  async function showOlder() {
    const put = await older();
    const first = list.current?.querySelector<HTMLElement>("[data-message]");
    if (!put || !first) return;
    const top = first.getBoundingClientRect().top;
    flushSync(put);
    window.scrollBy({ top: first.getBoundingClientRect().top - top, behavior: "instant" });
    // The button is above the older messages now, or gone.
    if (focusIsFree(list.current?.parentElement)) first.focus({ preventScroll: true });
  }

  return (
    <div className={styles.thread}>
      {next !== null ? <PressButton className={styles.older} busy={isReadingOlder} onClick={() => void showOlder()}>Show earlier messages</PressButton> : null}
      <ol ref={list} aria-label="Messages" className={styles.messages}>
        {messages.map((message, index) => {
          const { day } = dayAndTime(message.at);
          const isNewDay = index === 0 || dayAndTime(messages[index - 1].at).day !== day;
          return (
            <Fragment key={message.messageId}>
              {isNewDay ? <li className={styles.day}>{day}</li> : null}
              <li data-message={message.messageId} data-mine={message.mine || undefined} tabIndex={-1} className="focus-ring">
                <MessageItem message={message} accountId={accountId} name={name} isSeen={message.messageId === seenByOther} onDeleted={onDeleted} />
              </li>
            </Fragment>
          );
        })}
      </ol>
      {children}
      {messages.length === 0 && onTheirWay === 0 ? <p className="text-control text-ink-soft">No messages here yet.</p> : null}
      <p role="status" className="sr-only">{said}</p>
      {unseen > 0 ? <PressButton tone="primary" className={styles.news} onClick={toEnd}>{unseen === 1 ? "1 new message" : `${unseen} new messages`}</PressButton> : null}
      <div ref={end} />
    </div>
  );
}
