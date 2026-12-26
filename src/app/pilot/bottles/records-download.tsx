"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottlesQuery, BottlesRead } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { recheckAccount } from "@/lib/pilot/page-account";

import { NOT_READ, readBottles, type Sent } from "./bottles-api";
import { RISK } from "./claim-form";
import { recordsFile, type RecordRow } from "./records-file";
import { focusIsFree } from "./use-go-on";

/** Every page of a view, or the reason why one of them didn't come: a part never looks like the whole. */
async function readAll<Q extends BottlesQuery>(query: Q, accountId: string, signal: AbortSignal, onMore: (lines: number) => void): Promise<Sent<BottlesRead<Q["view"]>[]>> {
  let pages: BottlesRead<Q["view"]>[] = [], after: string | null = null, lines = 0;
  for (;;) {
    const sent: Sent<BottlesRead<Q["view"]>> = await readBottles({ ...query, ...(after !== null && { after }) }, accountId, signal);
    if (!sent.ok) return sent;
    pages = [...pages, sent.value];
    if (sent.value.next === null) return { ok: true, value: pages };
    // The same place again would go on for ever.
    if (sent.value.next === after) return NOT_READ;
    after = sent.value.next;
    onMore(lines += sent.value.rows.length);
  }
}
async function readRows(bottleId: string | null, ...how: [accountId: string, signal: AbortSignal, onMore: (lines: number) => void]): Promise<Sent<RecordRow[]>> {
  if (bottleId === null) {
    const all = await readAll({ view: "records" }, ...how);
    return all.ok ? { ok: true, value: all.value.flatMap(({ rows }) => rows) } : all;
  }
  const one = await readAll({ view: "bottle", id: bottleId }, ...how);
  if (!one.ok) return one;
  const { wine, capacityMl, gone } = one.value[one.value.length - 1].bottle;
  return { ok: true, value: one.value.flatMap(({ rows }) => rows.map((entry) => ({ bottleId, wine, capacityMl, gone, entry }))) };
}

/** Somebody else may be here now, so the page is hidden until that is known, and then it is read again. One bottle of theirs is just not found. */
const ASKS_AGAIN: ReadonlySet<string> = new Set([ACCOUNT_CHANGED, "SETUP_AUTH_REQUIRED", "BOTTLES_NOT_FOUND"]);
const many = (count: number, one: string) => `${count.toLocaleString()} ${one}${count === 1 ? "" : "s"}`;

/** Saves the history of one bottle, or of all of them when `bottleId` is null, as a file on the reader's device. */
export function RecordsDownload({ accountId, bottleId, tone }: { accountId: string; bottleId: string | null; tone?: "primary" }) {
  const [state, setState] = useState<{ isBusy: boolean; words: string; problem: string | null }>({ isBusy: false, words: "", problem: null });
  const [read, setRead] = useState(0);
  const button = useRef<HTMLButtonElement>(null), reading = useRef<AbortController | null>(null), file = useRef<string | null>(null);
  useEffect(() => {
    // Straight away, not when the page has noticed, so nothing is saved for whoever is here now. A return to the tab changes nobody.
    const stop = (event?: Event) => {
      if (event && isPilotVisibilityCheck(event)) return;
      reading.current?.abort();
      if (file.current !== null) URL.revokeObjectURL(file.current);
      file.current = null;
    };
    window.addEventListener("terroir:session-changed", stop);
    return () => { stop(); window.removeEventListener("terroir:session-changed", stop); };
  }, []);
  // A pressed button loses the focus while it is busy. Nothing on a hidden page can take it, so then it waits until the page is back.
  const isOwed = useRef(false);
  useEffect(() => {
    if (!isOwed.current || state.isBusy || button.current?.closest("[hidden]")) return;
    isOwed.current = false;
    if (focusIsFree(button.current)) button.current?.focus({ preventScroll: true });
  });

  function save(rows: readonly RecordRow[]): string {
    if (rows.length === 0) return "There is nothing to download yet. No bottle was ever in your collection.";
    const { csv, lines, bottles } = recordsFile(rows);
    if (file.current !== null) URL.revokeObjectURL(file.current);
    file.current = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = file.current;
    link.download = `terroir-bottle-${bottleId === null ? "histories" : "history"}-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    return `The download has started: ${many(lines, "line")}${bottleId === null ? ` about ${many(bottles, "bottle")}` : ""}. Look in your downloads to be sure that the file is there. What changed while we read it may be missing.`;
  }
  async function download() {
    // A second press can come before the button is drawn as busy.
    if (reading.current) return;
    const stop = new AbortController();
    reading.current = stop;
    isOwed.current = true;
    setRead(0);
    setState({ isBusy: true, words: "Reading everything first…", problem: null });
    try {
      const sent = await readRows(bottleId, accountId, stop.signal, setRead);
      if (stop.signal.aborted) return;
      if (!sent.ok && ASKS_AGAIN.has(sent.code)) recheckAccount();
      setState(sent.ok ? { isBusy: false, words: save(sent.value), problem: null } : { isBusy: false, words: "", problem: `No file was saved. ${sent.words}` });
    } catch {
      // Stopped, because the page is gone or somebody else may be here.
      if (!stop.signal.aborted) setState({ isBusy: false, words: "", problem: "No file was saved. This device couldn’t make it. Try again." });
    } finally {
      if (reading.current === stop) reading.current = null;
    }
  }
  return (
    <div className="grid justify-items-start gap-sm">
      <PressButton ref={button} tone={tone} busy={state.isBusy} onClick={() => void download()}>{bottleId === null ? "Download all histories (CSV)" : "Download this history (CSV)"}</PressButton>
      <p role="status" className="text-control empty:hidden">{state.words}</p>
      {state.isBusy && read > 0 ? <p className="text-control text-ink-soft">{many(read, "line")} so far.</p> : null}
      {state.problem === null ? null : <p role="alert" className={RISK}>{state.problem}</p>}
      <p className="text-control text-ink-soft">Keep the file private: it has your own words and the names of your places. It isn’t a backup, because Terroir can’t read it back in.</p>
    </div>
  );
}
