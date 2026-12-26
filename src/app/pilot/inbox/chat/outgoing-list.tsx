"use client";

import { PressButton } from "@/components/terroir-ui/press-button";

import inbox from "../inbox.module.css";
import { besidesWords } from "../inbox-words";
import styles from "./chat.module.css";
import type { UseOutbox } from "./use-outbox";

export type OutgoingListProps = Pick<UseOutbox, "draft" | "write" | "entries" | "isStuck" | "tryNow" | "sendAgain" | "takeOut"> & {
  /** A message can go out from here. */ canSend: boolean;
  /** There is a place to write here, now or once these are gone. */ canWrite: boolean;
};

/** The reader's own messages that the chat doesn't show yet, with what became of each, and the words that have no place to be written in. */
export function OutgoingList({ draft, write, entries, isStuck, tryNow, sendAgain, takeOut, canSend, canWrite }: OutgoingListProps) {
  const first = entries.find(({ sentAs }) => sentAs === null);
  return (
    <>
      {entries.length > 0 ? (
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
                      {canWrite && text !== null && photos.length > 0 ? <p className="text-control text-ink-soft">If you change it, add its photos again.</p> : null}
                      <div className={styles.actions}>
                        {canSend ? <PressButton size="sm" onClick={() => sendAgain(operationKey)}>Send again</PressButton> : null}
                        {canWrite && text !== null ? <PressButton size="sm" onClick={() => takeOut(operationKey, true)}>Change it</PressButton> : null}
                        <PressButton size="sm" onClick={() => takeOut(operationKey, false)}>Throw it away</PressButton>
                      </div>
                    </div>
                  ) : isFirst && isStuck ? (
                    // The button stays through each try, so that it keeps the focus.
                    <div className={styles.refused}>
                      <p role="status" className="text-control text-ink-soft">No answer yet, so we can’t tell if this arrived. Keep this chat open: we keep trying, and it arrives only once.</p>
                      <PressButton size="sm" onClick={tryNow}>Try now</PressButton>
                    </div>
                  ) : <p className={styles.time}>{sentAs !== null ? "Sent" : isFirst ? "Sending…" : "Waits for the one before it"}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
      {draft !== "" && !canWrite ? (
        <div className={styles.question}>
          <p className="text-control text-ink-soft">You were writing this. It isn’t sent.</p>
          <p dir="auto" className={styles.words}>{draft}</p>
          <PressButton size="sm" className="justify-self-start" onClick={() => write("")}>Throw it away</PressButton>
        </div>
      ) : null}
    </>
  );
}
