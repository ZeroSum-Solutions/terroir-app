"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Chat, PageChat } from "@/domains/pilot/inbox/port";

import { BlockButton } from "../../safety/block-button";
import { SheetProblem } from "../../safety/safety-sheet";
import { nameOf, pageHref } from "../inbox-words";
import { useInboxCommand } from "../use-inbox-command";
import styles from "./chat.module.css";

export type AboutChatProps = {
  chat: Chat | PageChat; accountId: string; /** The server doesn't show it any more. */ gone: boolean; /** Something that the reader wrote here waits to be sent. */ unsent: boolean;
  /** What the reader wrote is gone before an answer: they deleted it, or a moderator hid it. */ isTakenBack: boolean; /** There is an answer of the page here that can be read, and so reported. */ hasAnswer: boolean;
  /** Keeps what waits here from going out. */ rest: () => Promise<void>; onLeft: () => void; onBlocked: () => void;
};

/** Who the chat is with. */
export function ChatHeading({ other }: { other: AboutChatProps["chat"]["other"] }) {
  const name = nameOf(other);
  return (
    <h2 data-heading tabIndex={-1} className={`${styles.name} focus-ring`}>
      {other.state === "member"
        ? <Link href={`/pilot/people?id=${other.memberId}`} prefetch={false} className={`${styles.person} focus-ring`}><bdi>{name}</bdi> <span className={styles.handle}>@{other.handle}</span></Link>
        : other.state === "page" ? <Link href={pageHref(other.pageId)} prefetch={false} className={`${styles.person} focus-ring`}><bdi>{name}</bdi></Link> : name}
    </h2>
  );
}

/** The same with the ways out of it. */
export function AboutChat({ chat: { chatId, other, state }, accountId, gone, unsent, isTakenBack, hasAnswer, rest, onLeft, onBlocked }: AboutChatProps) {
  const [asked, setAsked] = useState(false);
  const { post, run, busy, problem, forget } = useInboxCommand(accountId);
  const question = useRef<HTMLDivElement>(null);
  const way = useRef<HTMLButtonElement>(null);
  const wasAsked = useRef(asked);
  useEffect(() => {
    if (asked) question.current?.focus();
    else if (wasAsked.current) way.current?.focus();
    wasAsked.current = asked;
  }, [asked]);
  const toPage = other.state === "page" || other.state === "hidden_page";

  async function leave() {
    // The question says that what waits goes with the chat, so none of it may overtake this.
    const sent = await run(async () => {
      await rest();
      return post({ kind: "leave", chatId, onlyRequest: false });
    });
    if (sent?.ok) onLeft();
  }

  return (
    <section aria-label="About this chat" className={styles.head}>
      <ChatHeading other={other} />
      {asked && !gone ? (
        <div key="question" ref={question} role="group" tabIndex={-1} aria-label="Leave this chat?" className={`${styles.question} focus-ring`}>
          <p>{toPage ? (isTakenBack ? "It leaves your inbox. If somebody has answered meanwhile, whoever runs this page can see that the chat has ended."
            : `It leaves your inbox and you can’t read it again.${state === "closed" ? "" : " Whoever runs this page may still read it and see that the chat has ended."}${hasAnswer ? " If an answer here should be reported, report it first." : ""}`) : isTakenBack ? "It leaves your inbox. We don’t tell them, but if they said yes while your message was there, they can see that the chat has ended." : state === "waiting"
            ? "If they haven’t answered, your message goes from their inbox too, and we don’t tell them. If they have said yes meanwhile, they can still read it, and they can see that the chat has ended."
            : `It leaves your inbox and you can’t read it again.${state === "open" ? " They can see that the chat has ended." : ""} If a message here should be reported, report it first.`}{unsent ? " What you wrote here and didn’t send goes with it." : ""}</p>
          {problem ? <SheetProblem>{problem.words}</SheetProblem> : null}
          <div className={styles.actions}>
            <PressButton tone="danger" busy={busy} onClick={() => void leave()}>{busy ? "Leaving…" : "Leave chat"}</PressButton>
            <PressButton disabled={busy} onClick={() => { setAsked(false); forget(); }}>Not now</PressButton>
          </div>
        </div>
      ) : (
        <div key="ways" className={styles.ways}>
          {/* A request has its own no. */}
          {gone || state === "request" ? null : <PressButton ref={way} onClick={() => { forget(); setAsked(true); }}>Leave chat</PressButton>}
          {other.state === "former" || toPage ? null : <BlockButton memberId={other.memberId} accountId={accountId} onBlocked={onBlocked} />}
        </div>
      )}
    </section>
  );
}
