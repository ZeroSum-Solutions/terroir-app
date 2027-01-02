import { WrittenText } from "@/components/terroir-ui/written-text";
import type { EventsRead } from "@/domains/pilot/clubs/port";
import { readingTime } from "@/domains/setup/reading-time";

import { Stars } from "../../reviews/stars";
import styles from "../clubs.module.css";

/** The stars, when, and the words. Plain text: what somebody typed is never read as anything else. */
export function NoteBody({ note: { words, halfStars, writtenAt } }: { note: Pick<EventsRead<"notes">["rows"][number], "words" | "halfStars" | "writtenAt"> }) {
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-sm gap-y-xs text-control">{halfStars === null ? null : <Stars halfStars={halfStars} />}<span className="text-ink-soft">{readingTime(writtenAt)}</span></p>
      {words ? <WrittenText text={words} className={`${styles.written} text-body`} /> : null}
    </>
  );
}
