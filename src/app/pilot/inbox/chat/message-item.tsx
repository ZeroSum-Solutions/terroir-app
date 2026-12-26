"use client";

import Link from "next/link";

import type { Message } from "@/domains/pilot/inbox/port";

import { Photo } from "../../media/photo";
import { GONE_WORDS, wineHref, wineLine } from "../inbox-words";
import styles from "./chat.module.css";

export type MessageItemProps = {
  message: Message; /** When it was written. */ time: string; /** The other person, in words. */ name: string;
  /** The other person has seen it, and none of the reader's own after it. */ isSeen: boolean;
};

/** One message. */
export function MessageItem({ message, time, name, isSeen }: MessageItemProps) {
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
        {wine ? <Link href={wineHref(wine)} prefetch={false} className={`${styles.wine} focus-ring`}>{wineLine(wine)}</Link> : null}
        {text === null && wine === null && photos.length === 0 ? <p>{GONE_WORDS}</p> : null}
      </div>
      <div className={styles.meta}>
        <span className={styles.time}>{time}{isSeen ? " · Seen" : ""}</span>
      </div>
    </div>
  );
}
