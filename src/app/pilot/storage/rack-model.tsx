import type { CSSProperties } from "react";

import type { Row } from "@/domains/pilot/storage/port";
import type { Opening } from "./slot-grid";
import styles from "./storage.module.css";

/** A usual row is as high as its openings are wide. A unit of one long row, or one of a single column, would be a line. */
const [USUAL, FLATTEST, TALLEST] = [10, 3, 0.5];

/**
 * A small picture of a unit in its own proportions: every row with its height, its openings and its gaps, and some of them `lit`. The words
 * beside it say the same, so a screen reader passes it by. A row is one box however many openings it has, because a list shows many units.
 */
export function RackModel({ rows, lit = [] }: { rows: readonly Row[]; lit?: readonly Opening[] }) {
  const wide = Math.max(...rows.map(({ columns }) => columns));
  const high = rows.reduce((sum, { height }) => sum + height, 0) / USUAL;
  return (
    <span aria-hidden="true" className={styles.model} style={{ aspectRatio: Math.min(Math.max(wide / high, TALLEST), FLATTEST) }}>
      {rows.map(({ columns, missing, pile, height }, index) => {
        const middle = (column: number) => ({ left: `${((column - 0.5) / columns) * 100}%` });
        // Two bottles can lie in one opening, and the rows can have been read before somebody changed them.
        const here = new Set(lit.filter(({ row, column }) => row === index + 1 && column <= columns && !missing.includes(column)).map(({ column }) => column));
        return (
          <span key={index} className={styles.shelf} data-pile={pile || undefined} style={{ "--columns": columns, flexGrow: height } as CSSProperties}>
            {missing.map((column) => <span key={column} className={styles.none} style={middle(column)} />)}
            {[...here].map((column) => <span key={column} data-lit={`${index + 1}/${column}`} className={styles.light} style={middle(column)} />)}
          </span>
        );
      })}
    </span>
  );
}
