import { useState } from "react";

import type { InboxRead } from "@/domains/pilot/inbox/port";
import { readingTime } from "@/domains/setup/reading-time";

import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import styles from "./inbox.module.css";
import { nameOf } from "./inbox-words";

type GoneRow = InboxRead<"received">["rows"][number];

/** Where somebody reports what a chat showed them before it was gone. */
export const GONE_HREF = "/pilot/inbox?view=received";

/**
 * Tells the writers apart by a number: no name is given for them. Each keeps the number that they came with for as long as the page is
 * open, because the newest message can be another person's after the next read. Null where there is only one. A producer's page has its name.
 */
export function useWriters(rows: readonly object[] | null): (row: GoneRow) => string | null {
  const [known, setKnown] = useState<readonly string[]>([]);
  const gone = (rows ?? []).filter((row): row is GoneRow => "messageId" in row && !("page" in row));
  const fresh = new Set(gone.flatMap(({ memberId }) => (memberId !== null && !known.includes(memberId) ? [memberId] : [])));
  if (fresh.size > 0) setKnown([...known, ...fresh]);
  const isOne = known.length + (gone.some(({ memberId }) => memberId === null) ? 1 : 0) < 2;
  return (row) => ("page" in row ? nameOf(row.page) : isOne ? null : row.memberId === null ? "Somebody without a profile now" : `Person ${known.indexOf(row.memberId) + 1}`);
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
