import { useMemo } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { ENTRY_SOURCES, type HistoryEntry } from "@/domains/pilot/bottles/port";

import styles from "./bottles.module.css";
import { earlierWords, entryWords, SOURCE_WORDS } from "./history-words";

/** One line of a history. The date is set apart, so its letters don't turn Terroir's own words around on a right-to-left device. `onUndo` is null for a line that can't be undone now, and `onChange` for one that isn't the owner's own words. */
export function HistoryLine({ entry, onUndo, onChange }: { entry: HistoryEntry; onUndo: (() => void) | null; onChange: (() => void) | null }) {
  // Each time in these words takes the device about ten formatters, and a history can have hundreds of lines. So they are made once for each read.
  const { title, date, details } = useMemo(() => entryWords(entry), [entry]);
  const before = useMemo(() => (entry.kind === "claim" ? entry.earlier.map((one) => ({ entryId: one.entryId, words: earlierWords(one) })) : []), [entry]);
  const said = entry.kind === "claim", undo = said ? "Take back" : entry.kind === "take_out" ? "Put it back" : "Undo";
  const over = (said && entry.takenBackAt !== null) || ("undone" in entry && entry.undone);
  return (
    <li tabIndex={-1} data-entry={entry.entryId} data-over={over || undefined} className={`${styles.line} ${ENTRY_SOURCES[entry.kind] === "owner" ? styles.said : ""} focus-ring`}>
      <p className="text-ledger text-ink-soft"><bdi>{said ? date : <time dateTime={entry.at}>{date}</time>}</bdi> · <span data-source>{SOURCE_WORDS[ENTRY_SOURCES[entry.kind]]}</span></p>
      <h3 className={`${styles.title} text-body-lg font-semibold`}>{title}</h3>
      {details.map((words, index) => <p key={index} className="whitespace-pre-line text-control">{words}</p>)}
      {before.length > 0 ? (
        <details className="mt-xs">
          <summary className="min-h-11 cursor-pointer py-sm text-control focus-ring">What you said before</summary>
          <ul className="grid gap-xs">{before.map(({ entryId, words }) => <li key={entryId} className="whitespace-pre-line text-control text-ink-soft">{words}</li>)}</ul>
        </details>
      ) : null}
      <div className="mt-xs flex flex-wrap gap-sm empty:hidden">
        {onChange ? <PressButton size="sm" aria-label={`Change: ${title}, ${date}`} onClick={onChange}>Change</PressButton> : null}
        {onUndo ? <PressButton size="sm" aria-label={`${undo}: ${title}, ${date}`} onClick={onUndo}>{undo}</PressButton> : null}
      </div>
    </li>
  );
}
