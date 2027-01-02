"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { isPageChat, isRoom, isTeamChat } from "@/domains/pilot/inbox/port";
import type { Person } from "@/domains/pilot/people/port";

import { focusIsFree } from "../../safety/free-focus";
import inbox from "../inbox.module.css";
import { dayAndTime, nameOf } from "../inbox-words";
import styles from "./chat.module.css";
import { answeredBy, type HeldChat } from "./held-chat";
import { KeptPlace } from "./kept-place";
import { MessageItem } from "./message-item";

export type MessageListProps = {
  held: HeldChat; accountId: string; /** The other person, or the club, in words. */ name: string;
  /** The server doesn't show this chat any more. */ gone: boolean;
  isReadingOlder: boolean; /** Reads them, and answers with what puts them on the page. */ older: () => Promise<(() => void) | null>;
  /** Why they didn't come. */ olderProblem: string | null;
  onDeleted: (messageId: string) => void; /** The reader blocked or muted somebody in a room, or may have. */ onApart: () => void;
  /** Whether the newest message is on the screen. */ onEnd: (isAtEnd: boolean) => void;
  /** The reader's own messages on their way, below the others, and how many. */ children?: ReactNode; onTheirWay?: number;
  /** What stands below them all. */ foot?: ReactNode; /** What stays on the screen while the messages move behind it. */ dock?: ReactNode;
};

/** The same one each time, so that setting it again draws nothing. */
const NONE: string[] = [];

/** Nobody can tell one former member from another, so each of their messages says that it is from one. */
const isSamePerson = (by: Person, before: HeldChat["messages"][number]) =>
  by.state !== "former" && "by" in before && before.by !== null && before.by.state !== "former" && before.by.memberId === by.memberId;

/**
 * The messages, oldest first. The page opens at the newest one and stays there while the reader is there. A reader further up
 * is never moved: a button says that something new came.
 */
export function MessageList({ held, accountId, name, gone, isReadingOlder, older, olderProblem, onDeleted, onApart, onEnd, children, onTheirWay = 0, foot, dock }: MessageListProps) {
  const { chat, messages, next, seenByOther } = held;
  const inRoom = isRoom(chat), inTeam = isTeamChat(chat);
  const thread = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const earlier = useRef<HTMLButtonElement>(null);
  const above = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const isOlder = useRef(false);
  const atEnd = useRef(true);
  const newest = messages.at(-1);
  const times = messages.map(({ at }) => dayAndTime(at));
  /** When the newest one that was ever here was written. */
  const last = useRef<string | undefined>(undefined);
  const drawn = useRef(false);
  /** What came while the reader was further up, and is still here. */
  const [came, setCame] = useState<string[]>([]);
  const unseen = came.length === 0 ? came : messages.filter(({ messageId, state }) => state === "shown" && came.includes(messageId)).map(({ messageId }) => messageId);
  const [said, setSaid] = useState({ words: "", about: "", name });
  // A name that was hidden since goes from here too, for good: when it comes back, that is no new message.
  if (said.name !== name) setSaid({ words: "", about: "", name });

  // All of it, with what stands below: the newest message alone would lie behind the dock.
  const toEnd = useCallback(() => thread.current?.scrollIntoView({ block: "end" }), []);
  /** Something is open on one message, and must not move away from under the reader. */
  const isBusy = useCallback(() => list.current?.querySelector('[aria-expanded="true"]') != null, []);

  /** The reader opened or closed a long message and stays at it, also when they were at the end and that isn't on the screen any more. */
  const onTurn = useCallback(() => {
    if (!atEnd.current || (end.current?.getBoundingClientRect().top ?? 0) <= window.innerHeight) return;
    atEnd.current = false;
    onEnd(false);
  }, [onEnd]);

  useEffect(() => {
    const mark = end.current;
    if (!mark) return;
    const watch = new IntersectionObserver((entries) => {
      // The last one is how it is now. A busy page hears of several at once.
      const isIn = entries.at(-1)?.isIntersecting === true;
      atEnd.current = isIn;
      if (isIn) setCame(NONE);
      onEnd(isIn);
    });
    watch.observe(mark);
    return () => watch.disconnect();
  }, [onEnd]);

  useLayoutEffect(() => {
    const [before, isFirst] = [last.current, !drawn.current];
    drawn.current = true;
    // Messages leave the page when their writer withdraws a consent, and come back with it. Neither is news.
    if (newest === undefined || (before !== undefined && newest.at <= before)) return;
    last.current = newest.at;
    const theirs = isFirst ? [] : messages.filter(({ mine, state, at }) => !mine && state === "shown" && (before === undefined || at > before));
    const busy = isBusy();
    if (atEnd.current && !busy) toEnd();
    // Where nothing moved, what came may be on the screen all the same.
    const isShown = atEnd.current && (!busy || (end.current?.getBoundingClientRect().top ?? 0) <= window.innerHeight);
    // Said here because the browser says it only after this is drawn, and by then the message would count as seen.
    if (!isShown && atEnd.current) {
      atEnd.current = false;
      onEnd(false);
    }
    if (isFirst) return;
    const news = theirs.length === 0 ? [] : [`${theirs.length === 1 ? "New message" : `${theirs.length} new messages`} ${inRoom ? "in" : inTeam ? "in the chat with" : "from"} ${name}`];
    queueMicrotask(() => {
      if (!isShown && theirs.length > 0) setCame((now) => [...now, ...theirs.map(({ messageId }) => messageId)]);
      setSaid({ words: [...news, ...(newest.mine && newest.state === "shown" ? ["Your message was sent"] : [])].join(". "), about: newest.messageId, name });
    });
  }, [messages, newest, name, inRoom, inTeam, toEnd, isBusy, onEnd]);

  // A reader at the end stays there when the messages or the place to write grow, unless they are busy with one message. What
  // is above them may still be loading when the page opens, so until the reader does something the same goes for the whole page.
  useEffect(() => {
    if (!thread.current) return;
    const page = document.body;
    const grown = new ResizeObserver(() => { if (atEnd.current && !isBusy()) toEnd(); });
    grown.observe(thread.current);
    grown.observe(page);
    const stop = () => grown.unobserve(page);
    const signs = ["pointerdown", "wheel", "keydown"] as const;
    for (const sign of signs) window.addEventListener(sign, stop, { once: true, passive: true });
    return () => { grown.disconnect(); for (const sign of signs) window.removeEventListener(sign, stop); };
  }, [toEnd, isBusy]);

  /** How much of the screen the dock covers, so that nothing the reader goes to is left behind it. */
  const measured = useCallback((dock: HTMLDivElement | null) => {
    if (!dock) return;
    bar.current = dock;
    const tell = () => thread.current?.style.setProperty("--dock", getComputedStyle(dock).position === "sticky" ? `${dock.offsetHeight + 8}px` : "0px");
    const grown = new ResizeObserver(tell);
    grown.observe(dock);
    // Read again here: the dock is there before the page around it is.
    return () => { bar.current = null; grown.disconnect(); thread.current?.style.removeProperty("--dock"); };
  }, []);

  // Somebody who sends a message goes to it.
  const before = useRef(onTheirWay);
  useLayoutEffect(() => {
    if (onTheirWay > before.current) toEnd();
    before.current = onTheirWay;
  }, [onTheirWay, toEnd]);

  // The button lost the focus while it was busy.
  useEffect(() => { if (olderProblem !== null && focusIsFree(null)) earlier.current?.focus({ preventScroll: true }); }, [olderProblem]);

  /** Puts them above what is being read, which stays where it is. */
  async function showOlder() {
    const put = await older();
    if (!put) return;
    // The button will be above the older messages, or gone.
    if (focusIsFree(above.current, list.current)) list.current?.querySelector<HTMLElement>("[data-message]")?.focus({ preventScroll: true });
    isOlder.current = true;
    flushSync(put);
    isOlder.current = false;
  }

  /** Goes to what came, and on from there: the button goes. When not all of it fits on the screen, the first one stands at the top. */
  function showNew() {
    const first = list.current?.querySelector<HTMLElement>(`[data-message="${CSS.escape(unseen[0] ?? "")}"]`);
    toEnd();
    first?.focus({ preventScroll: true });
    if (first && first.getBoundingClientRect().top < 0) first.scrollIntoView({ block: "start" });
    setCame(NONE);
  }

  return (
    <div ref={thread} className={styles.thread}>
      {next !== null && !gone ? (
        <div ref={above} className={styles.older}>
          {olderProblem ? <p role="alert" className={`${inbox.problem} text-control`}>{olderProblem}</p> : null}
          <PressButton ref={earlier} busy={isReadingOlder} onClick={() => void showOlder()}>Show earlier messages</PressButton>
        </div>
      ) : null}
      <KeptPlace list={list} dock={bar} isOlder={isOlder} messages={messages} />
      <ol ref={list} aria-label="Messages" className={styles.messages}>
        {messages.map((message, index) => {
          const { day, time } = times[index];
          const isNewDay = index === 0 || times[index - 1].day !== day;
          // All answers of a team stand on one side, so there the reader's own have a name above them too.
          const answers = answeredBy(held, message), by = "by" in message && !message.mine ? message.by : answers;
          const isNamed = by !== null && (isNewDay || !isSamePerson(by, messages[index - 1]));
          return (
            <Fragment key={message.messageId}>
              {isNewDay ? <li className={styles.day}>{day}</li> : null}
              <li data-message={message.messageId} data-mine={message.mine || answers !== null || undefined} tabIndex={-1} className="focus-ring">
                <MessageItem message={message} time={time} accountId={accountId} name={by ? nameOf(by) : name} writer={isNamed ? by : null} audience={inRoom ? "room" : inTeam ? "team" : isPageChat(chat) ? (chat.state === "closed" ? "past" : "page") : "one"} isSeen={message.messageId === seenByOther} onDeleted={onDeleted} onApart={onApart} onTurn={onTurn} />
              </li>
            </Fragment>
          );
        })}
      </ol>
      {children}
      {messages.length === 0 && onTheirWay === 0 ? <p className="text-control text-ink-soft">{gone || chat.state === "closed" ? "There is nothing to show here." : inRoom ? "Nothing to show here yet. What was written before you came into the club isn’t shown." : "No messages here yet."}</p> : null}
      {/* A new part each time, because the same words twice are said once. */}
      <p role="status" className="sr-only"><span key={said.about}>{said.words}</span></p>
      {foot}
      {unseen.length > 0 ? <div className={styles.news}><PressButton tone={dock ? "secondary" : "primary"} onClick={showNew}>{unseen.length === 1 ? "1 new message" : `${unseen.length} new messages`}</PressButton></div> : null}
      {dock ? <div ref={measured} className={styles.dock}>{dock}</div> : null}
      <div ref={end} className={styles.end} />
    </div>
  );
}
