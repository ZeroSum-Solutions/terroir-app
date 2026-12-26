"use client";

import { PressButton } from "@/components/terroir-ui/press-button";

import inbox from "../inbox.module.css";
import { besidesWords } from "../inbox-words";
import styles from "./chat.module.css";
import type { UseOutbox } from "./use-outbox";

/** The reader's own messages that the chat doesn't show yet, and what became of each. */
export function OutgoingList({ entries, isSending, tryNow, takeOut }: Pick<UseOutbox, "entries" | "isSending" | "tryNow" | "takeOut">) {
  if (entries.length === 0) return null;
  const first = entries.find(({ sentAs }) => sentAs === null);
  return (
    <ol aria-label="Messages on their way" className={styles.messages}>
      {entries.map((entry) => {
        const { operationKey, command: { text, wine, photos }, refused, sentAs } = entry;
        const beside = besidesWords(wine !== null, photos.length);
        const isFirst = entry === first;
        return (
          <li key={operationKey} data-mine data-outgoing={operationKey}>
            <div className={styles.message}>
              <div className={styles.bubble}>
                <span className="sr-only">You: </span>
                {text !== null ? <p dir="auto" className={styles.words}>{text}</p> : null}
                {beside ? <p>{beside}</p> : null}
              </div>
              {refused !== null ? (
                <div className={styles.refused}>
                  <p role="alert" className={`${inbox.problem} text-control`}>{refused}</p>
                  <div className={styles.actions}>
                    {text !== null ? <PressButton size="sm" onClick={() => takeOut(operationKey, true)}>Change it</PressButton> : null}
                    <PressButton size="sm" onClick={() => takeOut(operationKey, false)}>Throw it away</PressButton>
                  </div>
                </div>
              ) : isFirst && !isSending ? (
                <div className={styles.refused}>
                  <p role="status" className="text-control text-ink-soft">Not sent yet. We keep trying, and it arrives only once.</p>
                  <PressButton size="sm" onClick={tryNow}>Try now</PressButton>
                </div>
              ) : <p className={styles.time}>{sentAs !== null ? "Sent" : isFirst ? "Sending…" : "Waits for the one before it"}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
