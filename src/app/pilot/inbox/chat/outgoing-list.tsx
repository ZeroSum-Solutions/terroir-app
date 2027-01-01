"use client";

import type { ComponentProps } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import inbox from "../inbox.module.css";
import { besideWords } from "../inbox-words";
import type { Refused } from "../inbox-api";
import { Stopped, stops, WayOn } from "../stopped";
import styles from "./chat.module.css";
import { behind, canCarry as goesAlong, canComeBack, isGoneHere, isWineGone, type Outgoing } from "./outbox";
import type { UseOutbox } from "./use-outbox";

export type OutgoingListProps = Pick<UseOutbox, "draft" | "write" | "wine" | "choose" | "entries" | "isStuck" | "tryNow" | "stop" | "sendAgain" | "takeOut" | "change"> & {
  /** A message can go out from here. */ canSend: boolean;
  /** There is a place to write here, now or once these are gone, and whether it takes photos. */ canWrite: boolean; takesPhotos?: boolean;
  /** The words can go along to a new chat. */ canCarry?: boolean;
  /** A first message in doubt can be sent again though nothing new can: the server knows it by its key, and says if it arrived. */ canSettle?: boolean;
};

/** With the same wine or photos in it, or from a profile that is closed, it would be refused again. */
const NOT_AGAIN = ["INBOX_PHOTOS_LATER", "MEDIA_NOT_FOUND", "INBOX_WINE_NOT_FOUND", "INBOX_PROFILE_CHANGED"];

const hasPhotos = (entries: Outgoing[]) => entries.some(({ command }) => command.photos.length > 0);
const inOne = (...sentences: (string | false)[]) => sentences.filter(Boolean).join(" ") || null;
/** What becomes of the photos, of a wine that is gone, and of the messages behind this one, when it comes back to the field. */
function lostByChange(entries: Outgoing[], entry: Outgoing, takesPhotos: boolean): string | null {
  const out = [entry, ...behind(entries, entry)];
  const isMore = out.length > 1;
  return inOne(
    isMore && "If you change it, the messages behind it come back to the field too.",
    hasPhotos(out) && (isMore ? "Add their photos again." : takesPhotos ? "If you change it, add its photos again." : "If you change it, it goes without its photos."),
    isWineGone(entry) && "If you change it, it goes without that wine.",
  );
}

/** The same when it goes along to a new chat. */
const WITHOUT_WINE = "If you write to them again, this goes along without that wine: we can’t find it any more.";
const lostByCarrying = (entries: Outgoing[], entry: Outgoing) => inOne(
  hasPhotos([entry]) && "If you write to them again, this goes along without its photos.",
  entry.command.wine !== null && isGoneHere(entry.command.wine, entries) && WITHOUT_WINE,
);

/** Where nothing can be shown yet, so that nobody takes it for lost. */
export const KeptHere = () => <p className="text-control">What you wrote here is kept. You see what became of it once this has loaded.</p>;

/** The reader's own messages that the chat doesn't show yet, with what became of each, and the words that have no place to be written in. */
export function OutgoingList({ draft, write, wine: chosen, choose, entries, isStuck, tryNow, stop, sendAgain, takeOut, change, canSend, canWrite, takesPhotos = false, canCarry = false, canSettle = false }: OutgoingListProps) {
  const first = entries.find(({ sentAs }) => sentAs === null);
  return (
    <>
      {entries.length > 0 ? (
        <ol aria-label="Messages on their way" className={styles.messages}>
          {entries.map((entry) => {
            const { operationKey, command: { to, text, wine, photos }, wineWords = "A wine", refused, sentAs } = entry;
            const beside = besideWords(wine && wineWords, photos.length);
            const isFirst = entry === first;
            const canGo = canSend || (canSettle && to.kind === "member" && refused?.code === "doubt");
            const canChange = canWrite && canComeBack(entry);
            const lost = canCarry && goesAlong(entry) ? lostByCarrying(entries, entry) : canChange && refused !== null ? lostByChange(entries, entry, takesPhotos) : null;
            const isLost = lost ? <p className="text-control text-ink-soft">{lost}</p> : null;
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
                      {isLost}
                      <div className={styles.actions}>
                        {canGo && !NOT_AGAIN.includes(refused.code) ? <PressButton size="sm" onClick={() => sendAgain(operationKey)}>Send again</PressButton> : null}
                        {canChange ? <PressButton size="sm" onClick={() => change(operationKey)}>Change it</PressButton> : null}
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
                  {refused === null ? isLost : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
      {(draft !== "" || chosen) && !canWrite ? (
        <div className={styles.question}>
          <p className="text-control text-ink-soft">You were writing this. It isn’t sent.</p>
          {draft !== "" ? <p dir="auto" className={styles.words}>{draft}</p> : null}
          {chosen ? <p className={styles.wine}>{chosen.words}</p> : null}
          {chosen && canCarry && isGoneHere(chosen, entries) ? <p className="text-control text-ink-soft">{WITHOUT_WINE}</p> : null}
          <PressButton size="sm" className="justify-self-start" onClick={() => { write(""); choose(null); }}>Throw it away</PressButton>
        </div>
      ) : null}
    </>
  );
}

/** An account that is turned off may be on again later, so its page goes on showing what waits. The others show why it can't be used, and nothing else. */
export const showsUnsent = (refused: Refused | null) => !stops(refused) || refused?.code === "SETUP_ACTOR_DISABLED";
/** Why the reader can't use the chat now, with what waits in it. */
export function StoppedChat({ refused, outbox, page }: { refused: Refused; outbox: UseOutbox; page: ComponentProps<"div"> }) {
  return (
    <div {...page} className={styles.chat}>
      <Stopped refused={refused} />
      {showsUnsent(refused) ? <OutgoingList {...outbox} canSend={false} canWrite={false} /> : null}
    </div>
  );
}
