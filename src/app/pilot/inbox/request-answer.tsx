"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { SheetProblem } from "../safety/safety-sheet";
import { readInbox } from "./inbox-api";
import styles from "./inbox.module.css";
import { WayOn } from "./stopped";
import { useInboxCommand } from "./use-inbox-command";

export type RequestAnswerProps = {
  chatId: string; accountId: string; /** Who wrote. */ name: string; /** Something of the reader's own waits there to be sent. */ unsent: boolean;
  /** Keeps that from going out. */ rest: () => Promise<void>;
  onYes: () => void; onNo: (words: string) => void; /** An answer that may have been saved. */ onUnsure?: (answer: "yes" | "no") => void;
  /** Answered on another device, and maybe with a yes, or one of the two has blocked the other since. */ onMissing: (words: string, isOpen: boolean) => void;
};

/** A yes or a no to somebody's first message. The no is asked twice. */
export function RequestAnswer({ chatId, accountId, name, unsent, rest, onYes, onNo, onUnsure, onMissing }: RequestAnswerProps) {
  const { post, run, busy, problem, forget } = useInboxCommand(accountId);
  const [sure, setSure] = useState(false);
  /** It is saved, and what it leads to is on its way or waits for an open sheet. Nothing is asked any more: a no would end the chat for both. */
  const [isDone, setIsDone] = useState(false);
  const question = useRef<HTMLDivElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const wasSure = useRef(sure);
  // The button that was pressed is gone. The reader goes on at the question, and after "Not now" where they came from.
  useEffect(() => {
    if (sure) question.current?.focus();
    else if (wasSure.current) no.current?.focus();
    wasSure.current = sure;
  }, [sure]);

  async function sayYes() {
    const sent = await run(async () => {
      const said = await post({ kind: "accept", chatId });
      if (said.ok || said.code !== "unknown") return said;
      // The chat itself may tell what the lost answer would have.
      const now = await readInbox({ view: "chat", id: chatId }, accountId, new AbortController().signal);
      return now.ok && now.value.chat.state === "open" ? now : said;
    });
    if (sent?.ok) {
      setIsDone(true);
      return onYes();
    }
    if (sent?.code === "INBOX_NOT_FOUND") onMissing("That request isn’t there any more.", false);
    if (sent?.code === "unknown") onUnsure?.("yes");
  }

  async function sayNo() {
    const sent = await run(async () => {
      await rest();
      // The server refuses it for a chat that is open by now, and takes it for a newer request of the same person too. So nothing is asked first.
      return post({ kind: "leave", chatId, onlyRequest: true });
    });
    if (sent?.ok) {
      setIsDone(true);
      return onNo("That request is gone. We didn’t tell them.");
    }
    if (sent?.code === "INBOX_ANSWERED") onMissing(sent.words, true);
    if (sent?.code === "INBOX_NOT_FOUND") onMissing("That request isn’t there any more.", false);
    if (sent?.code === "unknown") onUnsure?.("no");
  }

  const isOver = busy || isDone;
  return (
    <>
      {problem ? <><SheetProblem>{problem.words}</SheetProblem><WayOn code={problem.code} /></> : null}
      {sure ? (
        <div ref={question} role="group" tabIndex={-1} aria-label={`Say no to ${name}?`} className={`${styles.question} focus-ring`}>
          <p>This message leaves your inbox. We don’t tell them, and you won’t see it if they write again, unless you write to them first.{unsent ? " What you wrote to them and didn’t send goes with it." : ""}</p>
          <div className={styles.actions}>
            <PressButton tone="danger" busy={isOver} onClick={() => void sayNo()}>{isOver ? "Saying no…" : "Say no"}</PressButton>
            <PressButton disabled={isOver} onClick={() => { setSure(false); forget(); }}>Not now</PressButton>
          </div>
        </div>
      ) : (
        <div className={styles.actions}>
          <PressButton busy={isOver} aria-label={`Say yes to ${name}`} onClick={() => void sayYes()}>{isOver ? "Saying yes…" : "Say yes"}</PressButton>
          <PressButton ref={no} disabled={isOver} aria-label={`Say no to ${name}`} onClick={() => { forget(); setSure(true); }}>Say no</PressButton>
        </div>
      )}
    </>
  );
}
