"use client";

import { Ellipsis } from "lucide-react";
import Link from "next/link";
import { memo, useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import type { Message, RoomMessage, TeamMessage } from "@/domains/pilot/inbox/port";
import type { Person } from "@/domains/pilot/people/port";
import { wineWords } from "@/domains/pilot/wines/port";

import { Photo } from "../../media/photo";
import { BlockButton } from "../../safety/block-button";
import { focusIsFree } from "../../safety/free-focus";
import { ReportButton } from "../../safety/report-button";
import { SheetProblem } from "../../safety/safety-sheet";
import { GONE_WORDS, nameOf, wineHref } from "../inbox-words";
import { useInboxCommand } from "../use-inbox-command";
import styles from "./chat.module.css";

export type MessageItemProps = {
  message: Message | RoomMessage | TeamMessage; /** When it was written. */ time: string; accountId: string; /** Who wrote it, in words, when it isn't the reader. */ name: string;
  /** The same person, where their name stands above it: in a room, over the first of what they wrote in a row. */ writer?: Person | null; /** It is in the room of a club. */ inRoom?: boolean;
  /** The other person has seen it, and none of the reader's own after it. */ isSeen: boolean;
  onDeleted: (messageId: string) => void; /** The reader blocked or muted who wrote it, or may have. */ onApart: () => void; /** The reader opened or closed a long one. */ onTurn: () => void;
};

/** One message, with what can be done about it behind a button of its own. A letter that is typed below them doesn't draw them all again. */
export const MessageItem = memo(function MessageItem({ message, time, accountId, name, writer = null, inRoom = false, isSeen, onDeleted, onApart, onTurn }: MessageItemProps) {
  /** Null before it was ever open. */
  const [open, setOpen] = useState<boolean | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const about = useRef<HTMLDivElement>(null);
  const id = useId();
  // A small screen may not show what has just opened.
  useEffect(() => { if (open) about.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  const { mine } = message;
  const by = writer ? <Writer person={writer} /> : null;
  // Said once: a name above it is for everybody.
  const silentBy = by ? null : <span className="sr-only">{mine ? "You" : name}: </span>;
  if (message.state === "removed") {
    return <>{by}<p className={styles.removed}>{silentBy}This message was removed <span className={styles.time}>{time}</span></p></>;
  }
  const { text, wine, photos } = message;
  // A chat of two has this above it. In a room their page may not show it: some people show that to nobody.
  const blocks = !mine && "by" in message && message.by && message.by.state !== "former" ? message.by.memberId : null;
  return (
    <div className={styles.message}>
      {by}
      <div className={styles.bubble}>
        {silentBy}
        {photos.length > 0 ? <div className={styles.photos}>{photos.map((photo) => <Photo key={photo.mediaId} photo={photo} />)}</div> : null}
        {text !== null ? <WrittenText text={text} className={styles.words} onTurn={onTurn} /> : null}
        {wine ? <Link href={wineHref(wine)} prefetch={false} className={`${styles.wine} focus-ring`}>{wineWords(wine)}</Link> : null}
        {text === null && wine === null && photos.length === 0 ? <p>{GONE_WORDS}</p> : null}
      </div>
      <div className={styles.meta}>
        <span className={styles.time}>{time}{isSeen ? " · Seen" : ""}</span>
        <button ref={more} type="button" className={`${styles.more} focus-ring`} aria-expanded={open === true} aria-controls={open ? id : undefined}
          aria-label={`More about ${mine ? "your message" : `the message from ${name}`}, ${time}`} onClick={() => setOpen(!open)}>
          <Ellipsis size={18} aria-hidden="true" />
        </button>
      </div>
      {/* What was typed in a report stays there also while this is closed. */}
      {open || (open === false && !mine) ? (
        <div ref={about} id={id} hidden={!open} className={styles.about}>
          {mine ? <Delete messageId={message.messageId} inRoom={inRoom} hasPhotos={photos.length > 0} accountId={accountId} onDeleted={onDeleted} onClose={() => { setOpen(false); more.current?.focus(); }} />
            : (
              <div className={styles.ways}>
                <ReportButton item={{ kind: "message", id: message.messageId }} accountId={accountId} />
                {blocks ? <BlockButton memberId={blocks} accountId={accountId} onBlocked={onApart} onMuted={onApart} onUnsure={onApart} /> : null}
              </div>
            )}
        </div>
      ) : null}
    </div>
  );
});

function Writer({ person }: { person: Person }) {
  return person.state === "member"
    ? <Link href={`/pilot/people?id=${person.memberId}`} prefetch={false} className={`${styles.writer} focus-ring`}><bdi>{person.displayName}</bdi></Link> : <p className={styles.writer}>{nameOf(person)}</p>;
}

function Delete({ messageId, inRoom, hasPhotos, accountId, onDeleted, onClose }: { messageId: string; inRoom: boolean; hasPhotos: boolean; accountId: string; onDeleted: (messageId: string) => void; onClose: () => void }) {
  const { send, busy, problem } = useInboxCommand(accountId);
  const question = useRef<HTMLDivElement>(null);
  useEffect(() => { question.current?.focus(); }, []);
  async function remove() {
    const sent = await send({ kind: "delete", messageId });
    if (!sent?.ok) return;
    // The buttons go with the message, and its place says what became of it.
    const [place, stayed] = [question.current?.closest("li"), focusIsFree(question.current)];
    onDeleted(messageId);
    if (stayed) place?.focus({ preventScroll: true });
  }
  return (
    <div ref={question} role="group" tabIndex={-1} aria-label="Delete this message?" className={`${styles.question} focus-ring`}>
      <p>Delete this message? It goes for {inRoom ? "everybody here" : "both of you"}{hasPhotos ? ", and its photos with it" : ""}. {inRoom ? "Some of them" : "They"} may have read it.</p>
      {problem ? <SheetProblem>{problem.words}</SheetProblem> : null}
      <div className={styles.actions}>
        <PressButton tone="danger" busy={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete"}</PressButton>
        <PressButton disabled={busy} onClick={onClose}>Not now</PressButton>
      </div>
    </div>
  );
}
