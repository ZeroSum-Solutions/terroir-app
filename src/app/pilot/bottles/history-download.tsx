"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottlesRead } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { recheckAccount } from "@/lib/pilot/page-account";

import { NOT_READ, readBottles, type Sent } from "./bottles-api";
import { RISK } from "./form-parts";
import { historyFile, type FileRow } from "./history-file";
import { focusIsFree } from "./use-go-on";

type Page = BottlesRead<"bottle"> | BottlesRead<"records">;
type Whole = { rows: readonly FileRow[]; pages: number };

const rowsOf = (page: Page): FileRow[] => {
  if (!("bottle" in page)) return page.rows;
  const { bottleId, wine, capacityMl, gone, state: { status } } = page.bottle;
  return page.rows.map((entry) => ({ bottleId, wine, capacityMl, gone, status, entry }));
};
/** How long it waits before it asks again for a page that was lost. */
const PAUSES_MS = [1_000, 4_000];
/** All bottles can be hundreds of pages, and one that is lost on the way would cost all that came before it. So such a page is asked for again. */
async function readRecords(from: { after?: string }, accountId: string, signal: AbortSignal): Promise<Sent<BottlesRead<"records">>> {
  for (const ms of PAUSES_MS) {
    const sent = await readBottles({ view: "records", ...from }, accountId, signal);
    if (sent.ok || sent.code !== "unknown") return sent;
    // Once it was stopped the next read sends nothing and throws.
    await new Promise((done) => { setTimeout(done, ms); });
  }
  return readBottles({ view: "records", ...from }, accountId, signal);
}
/** Every line of one bottle, or of all of them when `id` is null, or the reason why a page didn't come: a part never looks like the whole. */
async function readWhole(id: string | null, accountId: string, signal: AbortSignal, onMore: (lines: number) => void): Promise<Sent<Whole>> {
  let rows: readonly FileRow[] = [], after: string | null = null;
  for (let pages = 1; ; pages += 1) {
    const from: { after?: string } = after === null ? {} : { after };
    const sent: Sent<Page> = id === null ? await readRecords(from, accountId, signal) : await readBottles({ view: "bottle", id, ...from }, accountId, signal);
    if (!sent.ok) return sent;
    rows = [...rows, ...rowsOf(sent.value)];
    if (sent.value.next === null) return { ok: true, value: { rows, pages } };
    // The same place again would go on for ever.
    if (sent.value.next === after) return NOT_READ;
    after = sent.value.next;
    onMore(rows.length);
  }
}

/** The page asks at once who is here, and says it. When it was the same person after all, only this is left to say. */
const ABOUT_WHO: ReadonlySet<string> = new Set([ACCOUNT_CHANGED, "SETUP_AUTH_REQUIRED"]);
const many = (count: number, one: string) => `${count.toLocaleString()} ${one}${count === 1 ? "" : "s"}`;
const ONE = { press: "Download this history (CSV)", busy: "Reading the whole history first…", name: "history", lost: NOT_READ.words, note: "Keep the file private: it has your notes and the names of your places." };
const ALL = {
  press: "Download all histories (CSV)", busy: "Reading every history first…", name: "histories",
  // One history that can't be read stops this file for good, and the others can still be had.
  lost: "We couldn’t read all of it. Check the connection, then try again. The page of a bottle has a file of its own history too.",
  note: "Every line of the history of all your own bottles, from every collection that is yours. Bottles that are finished or have left are in it too. Photos aren’t included. Keep the file private: it has your notes and the names of your places.",
};

/** Saves the whole history of one bottle, or of all of the reader's own when `bottleId` is null, as a file on their device. It reads all of it again, also the lines that aren't on the screen. */
export function HistoryDownload({ accountId, bottleId }: { accountId: string; bottleId: string | null }) {
  const say = bottleId === null ? ALL : ONE;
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

  function save({ rows, pages }: Whole): string {
    if (rows.length === 0) return "There is nothing to download yet. You have never had a bottle in your collection.";
    const { csv, lines, bottles } = historyFile(rows);
    if (file.current !== null) URL.revokeObjectURL(file.current);
    // Spreadsheets need the mark at the start to read accents.
    file.current = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = file.current;
    link.download = `terroir-bottle-${say.name}-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.csv`;
    document.body.append(link);
    // This click is not the person's own, so the button still gets the focus back.
    const owed = isOwed.current;
    link.click();
    isOwed.current = owed;
    link.remove();
    return `The download has started: ${many(lines, "line")}${bottleId === null ? ` about ${many(bottles, "bottle")}` : ""}. Look in your downloads to be sure that the file is there.${pages > 1 ? " Changes saved while it was being prepared may be missing." : ""}`;
  }
  async function download() {
    // A second press can come before the button is drawn as busy.
    if (reading.current) return;
    const stop = new AbortController();
    reading.current = stop;
    isOwed.current = true;
    setRead(0);
    setState({ isBusy: true, words: say.busy, problem: null });
    try {
      const sent = await readWhole(bottleId, accountId, stop.signal, setRead);
      if (stop.signal.aborted) return;
      // Any other no goes for the page too: somebody else may be here, or it may not show this any more. So it is hidden and read again.
      if (!sent.ok && sent.code !== "unknown" && sent.code !== "not_ready") recheckAccount();
      setState(sent.ok ? { isBusy: false, words: save(sent.value), problem: null } : { isBusy: false, words: "", problem: `No file was saved. ${ABOUT_WHO.has(sent.code) ? "Try again." : sent.code === "unknown" ? say.lost : sent.words}` });
    } catch {
      // Stopped, because the page is gone or somebody else may be here.
      if (!stop.signal.aborted) setState({ isBusy: false, words: "", problem: "No file was saved. This device couldn’t make it. Try again." });
    } finally {
      if (reading.current === stop) reading.current = null;
    }
  }
  return (
    <div className="grid justify-items-start gap-sm">
      <PressButton ref={button} busy={state.isBusy} onClick={() => void download()}>{say.press}</PressButton>
      <p role="status" className="text-control empty:sr-only">{state.words}</p>
      {state.isBusy && read > 0 ? <p className="text-control text-ink-soft">{many(read, "line")} so far.</p> : null}
      {state.problem === null ? null : <p role="alert" className={RISK}>{state.problem}</p>}
      <p className="text-control text-ink-soft">{say.note}</p>
    </div>
  );
}
