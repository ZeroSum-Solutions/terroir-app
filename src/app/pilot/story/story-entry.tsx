import Link from "next/link";

import type { EventTime } from "@/domains/pilot/clubs/port";
import type { StoryEntry } from "@/domains/pilot/story/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { useMinute } from "../clubs/use-minute";
import { Photo } from "../media/photo";
import { ReportButton } from "../safety/report-button";
import { entryDate, itemPage, KINDS, SEEN_BY, sourceLine, starWords, tastingWords, vintageWords, type SourceLine } from "./story-words";
import styles from "./story.module.css";
import { entryKey } from "./use-story";

/** One entry of a story: its date, its kind and who says so always come first. */
export function StoryEntryView({ entry, accountId }: { entry: StoryEntry; accountId: string | null }) {
  const page = itemPage(entry);
  const vintages = vintageWords(entry.vintages);
  // No report for one's own, and none for a wine record: the wine's page has its own.
  const reported = entry.kind === "wine_statement" || entry.own !== null ? null : { kind: entry.kind, id: entry.id };
  return (
    <>
      <p className={styles.facts} data-new={entry.isNew ? entryKey(entry) : undefined}>
        {entry.isNew ? <><span className={styles.new}>New</span>{" "}</> : null}
        <span className={styles.date}>{entry.date === null ? entryDate(entry) : <time dir="auto" dateTime={entry.date}>{entryDate(entry)}</time>}</span>{" "}
        <span>{entry.kind === "club_event" ? <TastingKind time={entry.time} /> : KINDS[entry.kind]}{vintages && `, ${vintages}`}</span>
      </p>
      <Source line={sourceLine(entry.source)} />
      <Body entry={entry} />
      {entry.own === null ? null : <p className={styles.quiet}>{SEEN_BY[entry.own]}</p>}
      {page || reported ? (
        <div className={styles.actions}>
          {page ? <Link href={page.href} onClick={guarded(page.href)} className={`${styles.open} focus-ring`}>{page.words}</Link> : null}
          {reported ? <ReportButton item={reported} accountId={accountId} /> : null}
        </div>
      ) : null}
    </>
  );
}

/** It changes by itself when the tasting starts while the page is open. */
const TastingKind = ({ time }: { time: EventTime }) => tastingWords(time, useMinute());

function Source({ line: { words, href, note } }: { line: SourceLine }) {
  const name = <bdi>{words}</bdi>;
  return (
    <p className={styles.source}>
      {href === null ? <span className={styles.name}>{name}</span>
        : href.startsWith("/") ? <Link href={href} onClick={guarded(href)} className={`${styles.name} ${styles.link} focus-ring`}>{name}</Link>
        : <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={`${styles.name} ${styles.link} focus-ring`}>{name}<span className="sr-only"> (opens another site)</span></a>}
      {note === null ? null : <span className={styles.quiet}>{note}</span>}
    </p>
  );
}

function Body({ entry }: { entry: StoryEntry }) {
  switch (entry.kind) {
    case "club_event": return <p dir="auto" className={styles.title}>{entry.title}</p>;
    case "lesson": return <><p dir="auto" className={styles.title}>{entry.title}</p><p dir="auto" className={styles.words}>{entry.summary}</p></>;
    case "wine_review": return (
      <>
        <p>{starWords(entry.halfStars)}{entry.byProducer ? ", works or worked for the producer" : ""}{entry.editedAt === null ? "" : ", edited"}</p>
        <Words text={entry.text} cut={entry.cut} />
      </>
    );
    case "wine_statement": return <>{entry.rating === null ? null : <p>Rated {entry.rating} on its own scale</p>}<Words text={entry.text} cut={entry.cut} /></>;
    case "post": return <><Words text={entry.text} cut={entry.cut} />{entry.photo ? <div className={styles.photo}><Photo photo={entry.photo} /></div> : null}</>;
  }
}

const Words = ({ text, cut }: { text: string | null; cut: boolean }) => (text === null ? null : <p dir="auto" className={styles.words}>{text}{cut ? "…" : ""}</p>);
