import Link from "next/link";

import type { Room } from "@/domains/pilot/inbox/port";

import { clubHref } from "../inbox-words";
import styles from "./chat.module.css";

/** Whose room it is. The club's page has the way out of it, and each message the way to block who wrote it. */
export function AboutRoom({ room: { other: { clubId, name }, state }, gone }: { room: Room; /** The server doesn't show it any more. */ gone: boolean }) {
  return (
    <section aria-label="About this room" className={styles.head}>
      <h2 data-heading tabIndex={-1} className={`${styles.name} focus-ring`}>
        <Link href={clubHref(clubId)} prefetch={false} className={`${styles.person} focus-ring`}><bdi>{name}</bdi></Link>
      </h2>
      {state === "open" && !gone ? <p className="text-control text-ink-soft">What you write here is for the people who are in the club now. To leave this room, leave the club.</p> : null}
    </section>
  );
}
