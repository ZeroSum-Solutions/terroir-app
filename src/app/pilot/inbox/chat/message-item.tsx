"use client";

import { Ellipsis } from "lucide-react";
import Link from "next/link";
import { memo, useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Message } from "@/domains/pilot/inbox/port";
import { wineWords } from "@/domains/pilot/wines/port";

import { Photo } from "../../media/photo";
import { focusIsFree } from "../../safety/free-focus";
import { ReportButton } from "../../safety/report-button";
import { SheetProblem } from "../../safety/safety-sheet";
import { GONE_WORDS, wineHref } from "../inbox-words";
import { useInboxCommand } from "../use-inbox-command";
import styles from "./chat.module.css";

export type MessageItemProps = {
  message: Message; /** When it was written. */ time: string; accountId: string; /** The other person, in words. */ name: string;
  /** The other person has seen it, and none of the reader's own after it. */ isSeen: boolean;
  onDeleted: (messageId: string) => void;
};

/** One message, with what can be done about it behind a button of its own. A letter that is typed below them doesn't draw them all again. */
export const MessageItem = memo(function MessageItem({ message, time, accountId, name, isSeen, onDeleted }: MessageItemProps) {
  /** Null before it was ever open. */
  const [open, setOpen] = useState<boolean | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const about = useRef<HTMLDivElement>(null);
  const id = useId();
  // A small screen may not show what has just opened.
  useEffect(() => { if (open) about.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  const { mine } = message;
  const by = mine ? "You" : name;
  if (message.state === "removed") {
    return <p className={styles.removed}><span className="sr-only">{by}: </span>This message was removed <span className={styles.time}>{time}</span></p>;
  }
  const { text, wine, photos } = message;
  return (
    <div className={styles.message}>
      <div className={styles.bubble}>
        <span className="sr-only">{by}: </span>
        {photos.length > 0 ? <div className={styles.photos}>{photos.map((photo) => <Photo key={photo.mediaId} photo={photo} />)}</div> : null}
        {text !== null ? <p dir="auto" className={styles.words}>{text}</p> : null}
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
          {mine ? <Delete messageId={message.messageId} hasPhotos={photos.length > 0} accountId={accountId} onDeleted={onDeleted} onClose={() => { setOpen(false); more.current?.focus(); }} />
            : <ReportButton item={{ kind: "message", id: message.messageId }} accountId={accountId} />}
        </div>
      ) : null}
    </div>
  );
});

function Delete({ messageId, hasPhotos, accountId, onDeleted, onClose }: { messageId: string; hasPhotos: boolean; accountId: string; onDeleted: (messageId: string) => void; onClose: () => void }) {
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
      <p>Delete this message? It goes for both of you{hasPhotos ? ", and its photos with it" : ""}. They may have read it.</p>
      {problem ? <SheetProblem>{problem.words}</SheetProblem> : null}
      <div className={styles.actions}>
        <PressButton tone="danger" busy={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete"}</PressButton>
        <PressButton disabled={busy} onClick={onClose}>Not now</PressButton>
      </div>
    </div>
  );
}
