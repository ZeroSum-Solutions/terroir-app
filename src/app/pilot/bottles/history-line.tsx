import { ENTRY_SOURCES, type HistoryEntry } from "@/domains/pilot/bottles/port";

import styles from "./bottles.module.css";
import { earlierWords, entryWords, SOURCE_WORDS } from "./history-words";

/** One line of a history. The date is set apart, so its letters don't turn Terroir's own words around on a right-to-left device. */
export function HistoryLine({ entry }: { entry: HistoryEntry }) {
  const { title, date, details } = entryWords(entry);
  const said = entry.kind === "claim";
  const over = (said && entry.takenBackAt !== null) || ((entry.kind === "pour" || entry.kind === "waste") && entry.undone);
  return (
    <li tabIndex={-1} data-entry={entry.entryId} data-over={over || undefined} className={`${styles.line} ${said ? styles.said : ""} focus-ring`}>
      <p className="text-ledger text-ink-soft"><bdi>{said ? date : <time dateTime={entry.at}>{date}</time>}</bdi> · <span data-source>{SOURCE_WORDS[ENTRY_SOURCES[entry.kind]]}</span></p>
      <h3 className={`${styles.title} text-body-lg font-semibold`}>{title}</h3>
      {details.map((words, index) => <p key={index} className="whitespace-pre-line text-control">{words}</p>)}
      {said && entry.earlier.length > 0 ? (
        <details className="mt-xs">
          <summary className="min-h-11 cursor-pointer py-sm text-control focus-ring">What you said before</summary>
          <ul className="grid gap-xs">{entry.earlier.map((before) => <li key={before.entryId} className="whitespace-pre-line text-control text-ink-soft">{earlierWords(before)}</li>)}</ul>
        </details>
      ) : null}
    </li>
  );
}
