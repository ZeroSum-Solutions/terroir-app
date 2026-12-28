"use client";

import { PressButton } from "@/components/terroir-ui/press-button";

import inbox from "../inbox.module.css";
import { besidesWords } from "../inbox-words";
import type { Refused } from "../inbox-api";
import { Stopped, WayOn } from "../stopped";
import styles from "./chat.module.css";
import { behind, type Outgoing } from "./outbox";
import type { UseOutbox } from "./use-outbox";

export type OutgoingListProps = Pick<UseOutbox, "draft" | "write" | "entries" | "isStuck" | "tryNow" | "stop" | "sendAgain" | "takeOut" | "change"> & {
  /** A message can go out from here. */ canSend: boolean;
  /** There is a place to write here, now or once these are gone, and whether it takes photos. */ canWrite: boolean; takesPhotos?: boolean;
  /** The words can go along to a new chat. */ canCarry?: boolean;
  /** A first message in doubt can be sent again though nothing new can: the server knows it by its key, and says if it arrived. */ canSettle?: boolean;
};

/** With the same photos in it, or from a profile that is closed or an account that is turned off, it would be refused again. */
const NOT_AGAIN = ["SETUP_ACTOR_DISABLED", "INBOX_PHOTOS_LATER", "MEDIA_NOT_FOUND", "INBOX_PROFILE_CHANGED"];

/** What becomes of the photos, and of the messages behind this one, when its words are taken somewhere else. */
function whatIsLost(entries: Outgoing[], entry: Outgoing, takesPhotos: boolean): string | null {
  const others = behind(entries, entry);
  const hasPhotos = [entry, ...others].some(({ command }) => command.photos.length > 0);
  if (others.length > 0) return `If you change it, the messages behind it come back to the field too.${hasPhotos ? " Add their photos again." : ""}`;
  return !hasPhotos ? null : takesPhotos ? "If you change it, add its photos again." : "If you change it, it goes without its photos.";
}

/** Where nothing can be shown yet, so that nobody takes it for lost. */
export const KeptHere = () => <p className="text-control">What you wrote here is kept. You see what became of it once this has loaded.</p>;

/** The reader's own messages that the chat doesn't show yet, with what became of each, and the words that have no place to be written in. */
export function OutgoingList({ draft, write, entries, isStuck, tryNow, stop, sendAgain, takeOut, change, canSend, canWrite, takesPhotos = false, canCarry = false, canSettle = false }: OutgoingListProps) {
  const first = entries.find(({ sentAs }) => sentAs === null);
  return (
    <>
      {entries.length > 0 ? (
        <ol aria-label="Messages on their way" className={styles.messages}>
          {entries.map((entry) => {
            const { operationKey, command: { to, text, wine, photos }, refused, sentAs } = entry;
            const beside = besidesWords(wine !== null, photos.length);
            const isFirst = entry === first;
            const canGo = canSend || (canSettle && to.kind === "member" && refused?.code === "doubt");
            const lost = canWrite && text !== null ? whatIsLost(entries, entry, takesPhotos)
              : canCarry && text !== null && photos.length > 0 ? "If you write to them again, its words go along without the photos." : null;
            return (
              <li key={operationKey} data-mine data-outgoing={operationKey} tabIndex={-1} className="focus-ring">
                <div className={styles.message}>
                  <div className={styles.bubble}>
                    <span className="sr-only">You: </span>
                    {text !== null ? <p dir="auto" className={styles.words}>{text}</p> : null}
                    {beside ? <p>{beside}</p> : null}
                  </div>
                  {refused !== null ? (
                    <div className={styles.refused}>
                      <p role="alert" className={`${inbox.problem} text-control`}>{refused.words}</p>
                      <WayOn code={refused.code} />
                      {lost ? <p className="text-control text-ink-soft">{lost}</p> : null}
                      <div className={styles.actions}>
                        {canGo && !NOT_AGAIN.includes(refused.code) ? <PressButton size="sm" onClick={() => sendAgain(operationKey)}>Send again</PressButton> : null}
                        {canWrite && text !== null ? <PressButton size="sm" onClick={() => change(operationKey)}>Change it</PressButton> : null}
                        <PressButton size="sm" onClick={() => takeOut(operationKey)}>Throw it away</PressButton>
                      </div>
                    </div>
                  ) : isFirst && isStuck ? (
                    // The button stays through each try, so that it keeps the focus.
                    <div className={styles.refused}>
                      <p role="status" className="text-control text-ink-soft">No answer yet, so we can’t tell if this arrived. Keep this chat open: we keep trying, and it arrives only once.</p>
                      <div className={styles.actions}>
                        <PressButton size="sm" onClick={tryNow}>Try now</PressButton>
                        <PressButton size="sm" onClick={stop}>Stop trying</PressButton>
                      </div>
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

/** Why the reader can't use the chat now, with what became of the messages that were stopped by it. */
export function StoppedChat({ refused, outbox }: { refused: Refused; outbox: UseOutbox }) {
  const isHere = outbox.entries.some((entry) => entry.refused?.code === "SETUP_ACTOR_DISABLED");
  if (refused.code !== "SETUP_ACTOR_DISABLED" || !isHere) return <Stopped refused={refused} />;
  return <div className={styles.chat}><Stopped refused={refused} /><OutgoingList {...outbox} canSend={false} canWrite={false} /></div>;
}
