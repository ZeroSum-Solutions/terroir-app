import type { InboxRead } from "@/domains/pilot/inbox/port";
import { readingTime } from "@/domains/setup/reading-time";

import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import styles from "./inbox.module.css";

type GoneRow = InboxRead<"received">["rows"][number];

/** Where somebody reports what a chat showed them before it was gone. */
export const GONE_HREF = "/pilot/inbox?view=received";

/** Tells the writers apart by a number, newest first: no name is given for them. Null where there is only one. */
export function writersOf(rows: readonly GoneRow[]): (row: GoneRow) => string | null {
  const ids = [...new Set(rows.map(({ memberId }) => memberId))], known = ids.filter((id) => id !== null);
  return ({ memberId }) => (ids.length < 2 ? null : memberId === null ? "Somebody without a profile now" : `Person ${known.indexOf(memberId) + 1}`);
}

/** A message that no chat shows now. Only its time is known here, and not why it went: that could tell of a block. */
export function GoneMessage({ row: { messageId, at, memberId }, writer, accountId }: { row: GoneRow; writer: string | null; accountId: string }) {
  return (
    <article className={styles.request}>
      <div className={styles.chatHead}>
        <span className={styles.name}>{readingTime(at)}</span>
        {writer !== null ? <span className={styles.time}>{writer}</span> : null}
      </div>
      <div className={styles.safety}>
        <ReportButton item={{ kind: "message", id: messageId }} accountId={accountId} />
        {memberId !== null ? <BlockButton memberId={memberId} accountId={accountId} /> : null}
      </div>
    </article>
  );
}
