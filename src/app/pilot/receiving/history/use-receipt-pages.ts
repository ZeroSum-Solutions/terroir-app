"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ALL_RECEIPTS, type HistoryFilter, type ReceiptHistoryPage } from "@/domains/pilot/receiving/history-page";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { HistoryDenied, HistoryRefusal, loadReceiptHistory } from "../history-api";
import { firstView, refreshedView, withOlderPage, withoutCosts, withoutLostCosts, withRightsOf, type HistoryView, type KnownCosts } from "./history-view";

export type HistoryTask = "search" | "older" | "refresh" | "one";
export type HistoryProblem = { task: HistoryTask; message: string; retry: (() => void) | null };

const PROBLEMS: Record<HistoryTask, string> = {
  search: "Past receipts can’t load right now.",
  older: "Older receipts can’t load right now. The ones below are still here.",
  refresh: "The list couldn’t be brought up to date, so it may be missing your last change.",
  one: "That receipt can’t load right now.",
};

/**
 * The pages of one venue's receipts, read from the newest down.
 *
 * One read runs at a time and a newer one cancels the older, so a late answer
 * never lands over a newer search. `one` is a single receipt opened from a
 * link; the list behind it stays as it was. Mount it once per venue and person.
 */
export function useReceiptPages(scope: ReceivingScope, saved = 0) {
  const [view, setView] = useState<HistoryView | null>(null);
  const [one, setOne] = useState<HistoryView | null>(null);
  const [task, setTask] = useState<HistoryTask | null>("search");
  const [problem, setProblem] = useState<HistoryProblem | null>(null);
  const running = useRef<AbortController | null>(null);
  /** The last search asked for, which a refresh must finish when it interrupts one. */
  const wanted = useRef<HistoryFilter>(ALL_RECEIPTS);
  /** The receipt opened on its own, as of now: a refresh started before "Back to the list" must not bring it back. */
  const openId = useRef<string | null>(null);
  /** A refresh still owed to the list, when it failed or another read cut it short, with every receipt it must read again. */
  const owed = useRef<string[] | null>(null);
  /** A refresh that failed or was cut short. It stays until the list really was read again: another page that loads doesn't make up for it. */
  const [stale, setStale] = useState(false);

  /**
   * Every read goes through here. One answer without costs, or a refusal, is
   * enough to take the amounts off the screen at once: another read that is
   * slow or fails must not keep them there.
   */
  const read = useCallback(async (signal: AbortSignal | undefined, request: { filter: HistoryFilter; cursor: string | null }): Promise<ReceiptHistoryPage> => {
    const hideCosts = () => { if (!signal?.aborted) { setView(withoutCosts); setOne(withoutCosts); } };
    try {
      const page = await loadReceiptHistory(scope, signal, request);
      if (page.costs === undefined) hideCosts();
      return page;
    } catch (error) { if (error instanceof HistoryDenied) hideCosts(); throw error; }
  }, [scope]);

  const run = useCallback(async (kind: HistoryTask, work: (signal: AbortSignal) => Promise<void>, again: () => void, failed?: () => void): Promise<boolean> => {
    running.current?.abort();
    const controller = new AbortController(); running.current = controller;
    setTask(kind); setProblem(null);
    try { await work(controller.signal); return !controller.signal.aborted; }
    catch (error) {
      if (controller.signal.aborted) return false;
      if (failed) { failed(); return false; }
      setProblem(error instanceof HistoryRefusal ? { task: kind, message: error.message, retry: null } : { task: kind, message: PROBLEMS[kind], retry: again });
      return false;
    } finally { if (running.current === controller) { running.current = null; setTask(null); } }
  }, []);

  const search = useCallback(async function again(filter: HistoryFilter): Promise<boolean> {
    wanted.current = filter;
    return run("search", async (signal) => {
      const page = await read(signal, { filter, cursor: null });
      if (!signal.aborted) { owed.current = null; setStale(false); openId.current = null; setOne(null); setView(firstView(filter, page)); }
    }, () => void again(filter));
  }, [read, run]);

  useEffect(() => { queueMicrotask(() => void search(ALL_RECEIPTS)); return () => running.current?.abort(); }, [search]);

  /** Resolves with the first receipt it added, or null when nothing was. */
  async function older(): Promise<string | null> {
    if (!view?.nextCursor || task) return null;
    const { filter, nextCursor } = view; let first: string | null = null;
    const done = await run("older", async (signal) => {
      const page = await read(signal, { filter, cursor: nextCursor });
      if (!signal.aborted) setView((current) => current && current.nextCursor === nextCursor ? withOlderPage(current, page) : current);
      first = page.rows[0]?.receiptId ?? null;
    }, () => void older());
    return done ? first : null;
  }

  const loadOne = useCallback((receiptId: string, signal?: AbortSignal) =>
    read(signal, { filter: { ...ALL_RECEIPTS, receiptId }, cursor: null }), [read]);

  /** Opens one receipt that is not on screen. */
  async function openOne(receiptId: string): Promise<boolean> {
    return run("one", async (signal) => {
      const page = await loadOne(receiptId, signal);
      if (signal.aborted) return;
      if (!page.rows.length) throw new HistoryRefusal("That receipt isn’t in this venue’s history.");
      openId.current = receiptId; setOne(firstView({ ...ALL_RECEIPTS, receiptId }, page));
      setView((current) => current && withRightsOf(current, page));
    }, () => void openOne(receiptId));
  }

  /** Reads again after a change. `receiptId` is the receipt a correction touched. */
  async function refresh(receiptId?: string): Promise<boolean> {
    const filter = wanted.current, touched = [...new Set([...owed.current ?? [], ...receiptId ? [receiptId] : []])]; owed.current = touched;
    const done = await run("refresh", async (signal) => {
      const shown = openId.current;
      const [newest, open, ...corrected] = await Promise.all([read(signal, { filter, cursor: null }),
        shown ? loadOne(shown, signal) : null, ...touched.filter((id) => id !== shown).map((id) => loadOne(id, signal))]);
      if (signal.aborted) return;
      owed.current = null; setStale(false);
      const again = shown && touched.includes(shown) ? [open, ...corrected] : corrected, answers = [newest, open, ...corrected];
      setView((current) => withoutLostCosts(current?.filter === filter ? refreshedView(current, newest, again) : firstView(filter, newest), answers));
      if (shown && open && openId.current === shown) setOne(withoutLostCosts(firstView({ ...ALL_RECEIPTS, receiptId: shown }, open), answers));
    }, () => void refresh(), () => setStale(true));
    // Another read took its place. If that one doesn’t bring the list up to date, the warning has to be there.
    if (!done && owed.current) setStale(true);
    return done;
  }

  const seen = useRef(saved), latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; });
  useEffect(() => { if (seen.current !== saved) { seen.current = saved; queueMicrotask(() => void latest.current()); } }, [saved]);

  function closeOne() {
    openId.current = null; setOne(null); setProblem(null);
    if (task === "one") running.current?.abort();
    if (owed.current) void refresh();
  }

  const shown = one ?? view;
  /** The costs of a receipt already on screen, or undefined when it is not there. */
  const knownCosts = (receiptId: string): KnownCosts | undefined => shown?.costs?.get(receiptId) ?? view?.costs?.get(receiptId);
  /** The costs of a receipt that is not on screen, such as one from a saved draft. */
  const readCosts = useCallback(async (receiptId: string, signal: AbortSignal): Promise<KnownCosts> => {
    const page = await loadOne(receiptId, signal);
    return page.costs === null ? "unread" : page.costs ?? [];
  }, [loadOne]);

  /** Every wine on one receipt: as shown, or read again with `fresh`. A receipt is always listed with all of its wines. */
  const receiptLines = useCallback(async (receiptId: string, fresh = false) => {
    const known = fresh ? [] : shown?.rows.filter((row) => row.receiptId === receiptId) ?? [];
    return known.length ? known : (await loadOne(receiptId)).rows.filter((row) => row.receiptId === receiptId);
  }, [loadOne, shown]);
  const behind: HistoryProblem | null = stale && task !== "refresh" && task !== "search" ? { task: "refresh", message: PROBLEMS.refresh, retry: () => void refresh() } : null;

  return { view: shown, single: one !== null, task, problem, behind, receiptLines, search, older, openOne, closeOne, refresh, knownCosts, readCosts };
}
