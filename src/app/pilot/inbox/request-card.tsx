"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import { SheetProblem } from "../safety/safety-sheet";
import styles from "./inbox.module.css";
import { chatHref, nameOf, when, wineHref, wineLine, type ChatRow } from "./inbox-words";
import { useInboxCommand } from "./use-inbox-command";

/** Somebody's first message, with a yes or a no to it. */
export function RequestCard({ row, accountId, onAnswered }: { row: ChatRow; accountId: string; /** It is no request any more, and why. */ onAnswered: (words: string) => void }) {
  const { chatId, other, last, at } = row;
  const { send, busy, problem, forget } = useInboxCommand(accountId);
  const [sure, setSure] = useState(false);
  const question = useRef<HTMLDivElement>(null);
  const router = useRouter();
  useEffect(() => { if (sure) question.current?.focus(); }, [sure]);

  async function answer(kind: "accept" | "leave") {
    const sent = await send({ kind, chatId });
    if (sent?.ok && kind === "accept") return router.push(chatHref(chatId));
    if (sent?.ok) return onAnswered("That request is gone. We didn’t tell them.");
    // Answered on another device, or one of the two has blocked the other since.
    if (sent?.code === "INBOX_NOT_FOUND") onAnswered("That request isn’t there any more.");
  }

  const name = nameOf(other);
  return (
    <article className={styles.request}>
      <div className={styles.chatHead}>
        {other.state === "member" ? (
          <Link href={`/pilot/people?id=${other.memberId}`} prefetch={false} className={`${styles.person} focus-ring`}>
            <bdi className={styles.name}>{name}</bdi> <span className={styles.handle}>@{other.handle}</span>
          </Link>
        ) : <span className={styles.name}>{name}</span>}
        <span className={styles.time}>{when(at)}</span>
      </div>
      {last?.state === "shown" && last.text !== null ? <p className={styles.words} dir="auto">{last.text}</p> : null}
      {last?.state === "shown" && last.wine ? <Link href={wineHref(last.wine)} prefetch={false} className={`${styles.wine} focus-ring`}>{wineLine(last.wine)}</Link> : null}
      {problem ? <SheetProblem>{problem}</SheetProblem> : null}
      {sure ? (
        <div ref={question} role="group" tabIndex={-1} aria-label={`Say no to ${name}?`} className={`${styles.question} focus-ring`}>
          <p>This message goes from your inbox for good. We don’t tell them. They can’t write to you again, unless you write to them or follow them.</p>
          <div className={styles.actions}>
            <PressButton tone="danger" busy={busy} onClick={() => void answer("leave")}>{busy ? "Saying no…" : "Say no"}</PressButton>
            <PressButton disabled={busy} onClick={() => { setSure(false); forget(); }}>Not now</PressButton>
          </div>
        </div>
      ) : (
        <div className={styles.actions}>
          <PressButton busy={busy} aria-label={`Say yes to ${name}`} onClick={() => void answer("accept")}>{busy ? "Saying yes…" : "Say yes"}</PressButton>
          <PressButton disabled={busy} aria-label={`Say no to ${name}`} onClick={() => { forget(); setSure(true); }}>Say no</PressButton>
        </div>
      )}
      <div className={styles.safety}>
        {last ? <ReportButton item={{ kind: "message", id: last.messageId }} accountId={accountId} /> : null}
        {other.state === "former" ? null
          : <BlockButton memberId={other.memberId} accountId={accountId} onBlocked={() => onAnswered("They are blocked, and their message is out of your inbox.")} />}
      </div>
    </article>
  );
}
