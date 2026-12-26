"use client";

import { Fragment, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import type { Row } from "@/domains/pilot/storage/port";
import { cn } from "@/lib/utils";
import styles from "./storage.module.css";

/** One opening, as you face the unit. Column 0 is the row's own number. */
export type Opening = { row: number; column: number };
export type OpeningLook = {
  /** Everything about it for a screen reader, and what a press does. */
  words: string;
  /** What stands in the mark, such as "1/2". There is room for three characters. */
  text?: string;
  look: "empty" | "part" | "full" | "none";
  /** The one that was looked for. */
  lit?: boolean;
};
/** Where the focus goes when `turn` or the opening changes. */
export type GridFocus = { at: Opening; turn: number };

/**
 * An opening that is gone leaves the focus to the one that the Tab key goes to. The scroll that comes with the focus leaves an opening
 * partly under the row numbers, so it is a second step.
 */
function focusOn(grid: HTMLElement | null, opening: string | null, still = false) {
  const target = (opening === null ? null : grid?.querySelector<HTMLElement>(`[data-opening="${opening}"]`)) ?? grid?.querySelector<HTMLElement>('[tabindex="0"]');
  target?.focus({ preventScroll: true });
  if (!still) target?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
const closest = (columns: number[], to: number) => columns.reduce((best, column) => (Math.abs(column - to) < Math.abs(best - to) ? column : best));
/** The column numbers stand above the first row, above each row that has another number of openings, and again every ten rows. */
const NUMBERS_EVERY = 10;

/**
 * The openings of a unit, as many in a row as it has. It is one stop for the Tab key: the arrows go to the next opening, Home and End to
 * the ends of the row. A wide unit scrolls sideways, and the row numbers stay in view. `rowPress` makes the numbers buttons too, and
 * `gaps` shows the places without an opening, both for the page that changes the rows. While it is `waiting`, a press only tells
 * `onWaiting`, and the focus stays. What sticks to the top of the screen gives its height as `--under`, and the opening with the focus stays clear of it.
 * While it is `still`, the page doesn't scroll to an opening that gets the focus without a key.
 */
export function SlotGrid({ label, rows, show, onPress, rowPress, gaps = false, focus = null, still = false, disabled = false, waiting = false, onWaiting }: {
  label: string; rows: readonly Row[]; show: (at: Opening) => OpeningLook; onPress: (at: Opening) => void;
  rowPress?: { selected: number; onSelect: (row: number) => void }; gaps?: boolean; focus?: GridFocus | null; still?: boolean; disabled?: boolean; waiting?: boolean; onWaiting?: () => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState<Opening>(focus?.at ?? { row: 1, column: rowPress ? 0 : 1 });
  const first = rowPress ? 0 : 1;
  const wide = Math.max(...rows.map(({ columns }) => columns));
  /** The columns of a row that can have the focus. */
  const openings = (row: number) => {
    const { columns, missing } = rows[row - 1];
    return Array.from({ length: columns + 1 - first }, (_, index) => index + first).filter((column) => gaps || !missing.includes(column));
  };
  /** Rows and openings can go while one of them is the stop. */
  const row = Math.min(stop.row, rows.length);
  const tab = { row, column: closest(openings(row), stop.column) };

  // What has the focus can go when the rows are read again. Then the focus goes on at the Tab key's stop.
  const held = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (held.current === null || held.current.isConnected) return;
    held.current = null;
    if ((document.activeElement ?? document.body) === document.body) focusOn(grid.current, null, still);
  });

  const wanted = focus && `${focus.at.row}/${focus.at.column} ${focus.turn}`;
  const goTo = useEffectEvent((opening: string) => focusOn(grid.current, opening, still));
  useLayoutEffect(() => { if (wanted) goTo(wanted.split(" ")[0]); }, [wanted]);

  function move(event: KeyboardEvent) {
    // With one of these it is a shortcut of the browser, such as Alt and the left arrow for the page before.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const here = openings(tab.row);
    const at = here.indexOf(tab.column);
    const columns: Record<string, number> = { ArrowRight: here[at + 1] ?? tab.column, ArrowLeft: here[at - 1] ?? tab.column, Home: here[0], End: here.at(-1)! };
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!Object.hasOwn(columns, event.key) && by === 0) return;
    event.preventDefault();
    const next = Math.min(Math.max(tab.row + by, 1), rows.length);
    const to = by === 0 ? { row: tab.row, column: columns[event.key] } : { row: next, column: next === tab.row ? tab.column : closest(openings(next), tab.column) };
    setStop(to);
    focusOn(grid.current, `${to.row}/${to.column}`);
  }
  const button = (at: Opening, press: () => void) => ({
    type: "button" as const, disabled, tabIndex: at.row === tab.row && at.column === tab.column ? 0 : -1, "data-opening": `${at.row}/${at.column}`, onFocus: () => setStop(at),
    "aria-disabled": waiting || undefined, onClick: () => { if (waiting) onWaiting?.(); else press(); },
  });

  return (
    <div className={styles.scroll}>
      {/* The buttons inside have the focus, one at a time. A row's number is a column of its own only when it is a button. */}
      {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus */}
      <div
        ref={grid} role="grid" aria-label={label} aria-rowcount={rows.length} aria-colcount={wide + 1 - first} className={styles.grid} style={{ "--wide": wide, "--numbers": rowPress ? "44px" : "24px" } as object}
        onKeyDown={move} onFocus={({ target }) => { held.current = target; }} onBlur={() => { held.current = null; }}
      >
        {rows.map(({ columns, missing, height }, index) => {
          const number = index + 1;
          return (
            <Fragment key={index}>
              {index % NUMBERS_EVERY === 0 || rows[index - 1].columns !== columns ? (
                <div aria-hidden="true" className={cn(styles.row, styles.numbers)}>
                  <span className={styles.number} />
                  {Array.from({ length: columns }, (_, at) => <span key={at} className={styles.gap}>{at + 1}</span>)}
                </div>
              ) : null}
              <div role="row" aria-rowindex={number} className={styles.row} style={{ "--height": Math.min(Math.max(height, 8), 20) / 10 } as object}>
                {rowPress ? (
                  <div role="rowheader" aria-colindex={1} className={styles.number}>
                    <button {...button({ row: number, column: 0 }, () => rowPress.onSelect(number))} aria-pressed={rowPress.selected === number} aria-label={`Row ${number}`} className={cn(styles.pick, "focus-ring-inset")}>{number}</button>
                  </div>
                ) : <span aria-hidden="true" className={styles.number}>{number}</span>}
                {Array.from({ length: columns }, (_, at) => at + 1).map((column) => {
                  if (missing.includes(column) && !gaps) return <div key={column} role="presentation" className={styles.gap} />;
                  const at = { row: number, column };
                  const { words, text, look, lit } = show(at);
                  return (
                    <div key={column} role="gridcell" aria-colindex={column + 1 - first} className={styles.cell}>
                      <button {...button(at, () => onPress(at))} aria-label={words} data-look={look} data-lit={lit || undefined} className={cn(styles.opening, "focus-ring")}>
                        <span className={styles.mark}>{text}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
