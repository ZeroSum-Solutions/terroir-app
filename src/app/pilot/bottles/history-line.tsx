import { PressButton } from "@/components/terroir-ui/press-button";
import { ENTRY_SOURCES, type HistoryEntry } from "@/domains/pilot/bottles/port";

import styles from "./bottles.module.css";
import type { ClaimEntry } from "./claim-form";
import { earlierWords, entryWords, SOURCE_WORDS } from "./history-words";

/**
 * One line of a history. The date is set apart, so its letters don't turn Terroir's own words around on a right-to-left device.
 * Only what the owner said can be changed or taken back, and only some lines can be undone. While a form is open nothing is, and all three are null.
 */
export function HistoryLine({ entry, onChange, onTakeBack, onUndo }: { entry: HistoryEntry; onUndo: (() => void) | null; onChange: ((entry: ClaimEntry) => void) | null; onTakeBack: ((entry: ClaimEntry) => void) | null }) {
  const { title, date, details } = entryWords(entry);
  const said = entry.kind === "claim", undo = entry.kind === "take_out" ? "Put it back" : "Undo";
  const over = (said && entry.takenBackAt !== null) || ("undone" in entry && entry.undone);
  return (
    <li tabIndex={-1} data-entry={entry.entryId} data-over={over || undefined} className={`${styles.line} ${ENTRY_SOURCES[entry.kind] === "owner" ? styles.said : ""} focus-ring`}>
      <p className="text-ledger text-ink-soft"><bdi>{said ? date : <time dateTime={entry.at}>{date}</time>}</bdi> · <span data-source>{SOURCE_WORDS[ENTRY_SOURCES[entry.kind]]}</span></p>
      <h3 className={`${styles.title} text-body-lg font-semibold`}>{title}</h3>
      {details.map((words, index) => <p key={index} className="whitespace-pre-line text-control">{words}</p>)}
      {said && entry.earlier.length > 0 ? (
        <details className="mt-xs">
          <summary className="min-h-11 cursor-pointer py-sm text-control focus-ring">What you said before</summary>
          <ul className="grid gap-xs">{entry.earlier.map((before) => <li key={before.entryId} className="whitespace-pre-line text-control text-ink-soft">{earlierWords(before)}</li>)}</ul>
        </details>
      ) : null}
      {said && entry.takenBackAt === null && onChange && onTakeBack ? (
        <div className="mt-xs flex flex-wrap gap-sm">
          <PressButton size="sm" aria-label={`Change: ${title}, ${date}`} onClick={() => onChange(entry)}>Change</PressButton>
          <PressButton size="sm" aria-label={`Take back: ${title}, ${date}`} onClick={() => onTakeBack(entry)}>Take back</PressButton>
        </div>
      ) : null}
      {onUndo ? <PressButton size="sm" className="mt-xs justify-self-start" aria-label={`${undo}: ${title}, ${date}`} onClick={onUndo}>{undo}</PressButton> : null}
    </li>
  );
}
