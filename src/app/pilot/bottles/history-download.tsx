"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottlesRead } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { recheckAccount } from "@/lib/pilot/page-account";

import { NOT_READ, readBottles, type Sent } from "./bottles-api";
import { RISK } from "./form-parts";
import { historyFile } from "./history-file";
import { focusIsFree } from "./use-go-on";

type Page = BottlesRead<"bottle">;
type Whole = Pick<Page, "bottle" | "rows"> & { pages: number };

/** The bottle as its last page has it and every line, or the reason why a page didn't come: a part never looks like the whole. */
async function readWhole(id: string, accountId: string, signal: AbortSignal, onMore: (lines: number) => void): Promise<Sent<Whole>> {
  let rows: Page["rows"] = [], after: string | null = null;
  for (let pages = 1; ; pages += 1) {
    const sent: Sent<Page> = await readBottles({ view: "bottle", id, ...(after !== null && { after }) }, accountId, signal);
    if (!sent.ok) return sent;
    rows = [...rows, ...sent.value.rows];
    if (sent.value.next === null) return { ok: true, value: { bottle: sent.value.bottle, rows, pages } };
    // The same place again would go on for ever.
    if (sent.value.next === after) return NOT_READ;
    after = sent.value.next;
    onMore(rows.length);
  }
}

/** The page asks at once who is here, and says it. When it was the same person after all, only this is left to say. */
const ABOUT_WHO: ReadonlySet<string> = new Set([ACCOUNT_CHANGED, "SETUP_AUTH_REQUIRED"]);
const linesOf = (count: number) => `${count.toLocaleString()} ${count === 1 ? "line" : "lines"}`;

/** Saves the whole history of one bottle as a file on the reader's device, also the lines that aren't on the screen yet. */
export function HistoryDownload({ accountId, bottleId }: { accountId: string; bottleId: string }) {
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
    // Whoever went on to something else meanwhile stays there, also when that is busy itself and lost the focus too.
    const goOn = ({ target }: Event) => { if (!button.current?.contains(target as Node)) isOwed.current = false; };
    const signs = ["focusin", "click"] as const;
    for (const sign of signs) document.addEventListener(sign, goOn, true);
    return () => { for (const sign of signs) document.removeEventListener(sign, goOn, true); };
  }, []);
  useEffect(() => {
    if (!isOwed.current || state.isBusy || button.current?.closest("[hidden]")) return;
    isOwed.current = false;
    if (focusIsFree(button.current, null)) button.current?.focus({ preventScroll: true });
  });

  function save({ bottle, rows, pages }: Whole): string {
    const { csv, lines } = historyFile(bottle, rows);
    if (file.current !== null) URL.revokeObjectURL(file.current);
    // Spreadsheets need the mark at the start to read accents.
    file.current = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = file.current;
    link.download = `terroir-bottle-history-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.csv`;
    document.body.append(link);
    // This click is not the person's own, so the button still gets the focus back.
    const owed = isOwed.current;
    link.click();
    isOwed.current = owed;
    link.remove();
    return `The download has started: ${linesOf(lines)}. Look in your downloads to be sure that the file is there.${pages > 1 ? " Changes saved while it was being prepared may be missing." : ""}`;
  }
  async function download() {
    // A second press can come before the button is drawn as busy.
    if (reading.current) return;
    const stop = new AbortController();
    reading.current = stop;
    isOwed.current = true;
    setRead(0);
    setState({ isBusy: true, words: "Reading the whole history first…", problem: null });
    try {
      const sent = await readWhole(bottleId, accountId, stop.signal, setRead);
      if (stop.signal.aborted) return;
      // A clear no goes for the page too: somebody else may be here, or it may not show this bottle any more. So it is hidden and read again.
      if (!sent.ok && sent.code !== "unknown") recheckAccount();
      setState(sent.ok ? { isBusy: false, words: save(sent.value), problem: null } : { isBusy: false, words: "", problem: `No file was saved. ${ABOUT_WHO.has(sent.code) ? "Try again." : sent.words}` });
    } catch {
      // Stopped, because the page is gone or somebody else may be here.
      if (!stop.signal.aborted) setState({ isBusy: false, words: "", problem: "No file was saved. This device couldn’t make it. Try again." });
    } finally {
      if (reading.current === stop) reading.current = null;
    }
  }
  return (
    <div className="grid justify-items-start gap-sm">
      <PressButton ref={button} busy={state.isBusy} onClick={() => void download()}>Download this history (CSV)</PressButton>
      <p role="status" className="text-control empty:sr-only">{state.words}</p>
      {state.isBusy && read > 0 ? <p className="text-control text-ink-soft">{linesOf(read)} so far.</p> : null}
      {state.problem === null ? null : <p role="alert" className={RISK}>{state.problem}</p>}
      <p className="text-control text-ink-soft">Keep the file private: it has your notes and the names of your places.</p>
    </div>
  );
}
