"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { SheetProblem } from "../safety/safety-sheet";
import styles from "./inbox.module.css";
import { useInboxCommand } from "./use-inbox-command";

export type RequestAnswerProps = {
  chatId: string; accountId: string; /** Who wrote. */ name: string;
  onYes: () => void; onNo: (words: string) => void;
  /** Answered on another device, or one of the two has blocked the other since. */ onMissing: (words: string) => void;
};

/** A yes or a no to somebody's first message. The no is asked twice. */
export function RequestAnswer({ chatId, accountId, name, onYes, onNo, onMissing }: RequestAnswerProps) {
  const { send, busy, problem, forget } = useInboxCommand(accountId);
  const [sure, setSure] = useState(false);
  const question = useRef<HTMLDivElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const wasSure = useRef(sure);
  // The button that was pressed is gone. The reader goes on at the question, and after "Not now" where they came from.
  useEffect(() => {
    if (sure) question.current?.focus();
    else if (wasSure.current) no.current?.focus();
    wasSure.current = sure;
  }, [sure]);

  async function answer(kind: "accept" | "leave") {
    const sent = await send({ kind, chatId });
    if (sent?.ok && kind === "accept") return onYes();
    if (sent?.ok) return onNo("That request is gone. We didn’t tell them.");
    if (sent?.code === "INBOX_NOT_FOUND") onMissing("That request isn’t there any more.");
  }

  return (
    <>
      {problem ? <SheetProblem>{problem}</SheetProblem> : null}
      {sure ? (
        <div ref={question} role="group" tabIndex={-1} aria-label={`Say no to ${name}?`} className={`${styles.question} focus-ring`}>
          <p>This message leaves your inbox. We don’t tell them, and you won’t see it if they write again, unless you write to them first.</p>
          <div className={styles.actions}>
            <PressButton tone="danger" busy={busy} onClick={() => void answer("leave")}>{busy ? "Saying no…" : "Say no"}</PressButton>
            <PressButton disabled={busy} onClick={() => { setSure(false); forget(); }}>Not now</PressButton>
          </div>
        </div>
      ) : (
        <div className={styles.actions}>
          <PressButton busy={busy} aria-label={`Say yes to ${name}`} onClick={() => void answer("accept")}>{busy ? "Saying yes…" : "Say yes"}</PressButton>
          <PressButton ref={no} disabled={busy} aria-label={`Say no to ${name}`} onClick={() => { forget(); setSure(true); }}>Say no</PressButton>
        </div>
      )}
    </>
  );
}
