"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";

/** How many wines are drawn at first, and with each press. A whole cellar at once makes a phone slow. */
export const ROWS = 100;

/** Wines in their order, a part at a time. `listed` names the search and filter: another one starts at the top again. The open wine is always drawn. */
export function WineRows({ wines, listed, openId, row }: { wines: AdviceCandidate[]; listed: string; openId: string | null; row: (c: AdviceCandidate) => ReactNode }) {
  const [reach, setReach] = useState({ listed, rows: ROWS });
  const rows = Math.max(reach.listed === listed ? reach.rows : ROWS, wines.findIndex(c => c.packageId === openId) + 1);
  // Kept, so closing the open wine doesn't take it off the screen.
  if (reach.listed !== listed || reach.rows !== rows) setReach({ listed, rows });
  const rest = wines.length - rows;
  const list = useRef<HTMLDivElement>(null), firstNew = useRef<number | null>(null);
  // The button moves below the new wines or goes, so the first new wine takes the focus.
  useEffect(() => {
    if (firstNew.current === null) return;
    list.current?.children[firstNew.current]?.querySelector("button")?.focus();
    firstNew.current = null;
  }, [rows]);
  return <>
    <div ref={list} className="mt-3xs">{wines.slice(0, rows).map(row)}</div>
    {rest > 0 ? <PressButton className="mt-md" onClick={() => { firstNew.current = rows; setReach({ listed, rows: rows + ROWS }); }}>Show {Math.min(rest, ROWS)} more</PressButton> : null}
  </>;
}
