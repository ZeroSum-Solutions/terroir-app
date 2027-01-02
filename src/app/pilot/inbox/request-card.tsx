"use client";

import Link from "next/link";

import { WrittenText } from "@/components/terroir-ui/written-text";
import { wineWords } from "@/domains/pilot/wines/port";

import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import { emptyPlace, isUnsent, openOutbox, restPlace } from "./chat/outbox";
import styles from "./inbox.module.css";
import { GONE_WORDS, nameOf, when, wineHref, type RequestRow } from "./inbox-words";
import { RequestAnswer } from "./request-answer";

export type RequestCardProps = {
  row: RequestRow; accountId: string; onYes: () => void; /** An answer that may have been saved. */ onUnsure: (answer: "yes" | "no") => void;
  /** It is no request any more, and why. */ onGone: (words: string) => void; /** They were blocked, on a sheet that closes now. */ onBlocked: () => void;
  /** The same for a mute. */ onMuted: () => void; /** A block or a mute that may have been saved. */ onMaybeOut: () => void;
};

/** Somebody's first message, with a yes or a no to it. */
export function RequestCard({ row, accountId, onYes, onUnsure, onGone, onBlocked, onMuted, onMaybeOut }: RequestCardProps) {
  const { chatId, other, last, at } = row;
  const name = nameOf(other);
  /** Where the reader may have written to them, on a page that was left. */
  const place = `id=${chatId}` as const;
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
      {last?.state === "shown" && last.text !== null ? <WrittenText text={last.text} className={styles.words} /> : null}
      {last?.state === "shown" && last.wine ? <Link href={wineHref(last.wine)} prefetch={false} className={`${styles.wine} focus-ring`}>{wineWords(last.wine)}</Link> : null}
      {last?.state === "shown" && last.text === null && last.wine === null ? <p className="text-ink-soft">{GONE_WORDS}</p> : null}
      <RequestAnswer chatId={chatId} accountId={accountId} name={name} unsent={isUnsent(openOutbox(accountId, place))} rest={() => restPlace(accountId, place)}
        onYes={onYes} onUnsure={onUnsure} onNo={(words) => { emptyPlace(accountId, place); onGone(words); }} onMissing={onGone} />
      <div className={styles.safety}>
        {last ? <ReportButton item={{ kind: "message", id: last.messageId }} accountId={accountId} /> : null}
        {other.state === "former" ? null
          : <BlockButton memberId={other.memberId} accountId={accountId} onBlocked={() => { emptyPlace(accountId, place); onBlocked(); }} onMuted={onMuted} onUnsure={onMaybeOut} />}
      </div>
    </article>
  );
}
