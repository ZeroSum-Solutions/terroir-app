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
export function useReceiptPages(scope: ReceivingScope) {
  const [view, setView] = useState<HistoryView | null>(null);
  const [one, setOne] = useState<HistoryView | null>(null);
  const [task, setTask] = useState<HistoryTask | null>("search");
  const [problem, setProblem] = useState<HistoryProblem | null>(null);
  const running = useRef<AbortController | null>(null);
  /** The last search asked for, which a refresh must finish when it interrupts one. */
  const wanted = useRef<HistoryFilter>(ALL_RECEIPTS);
  /** The receipt opened on its own, as of now: a refresh started before "Back to the list" must not bring it back. */
  const openId = useRef<string | null>(null);
  /** A refresh still owed to the list, when it failed or another read cut it short. */
  const owed = useRef<{ receiptId?: string } | null>(null);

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

  const run = useCallback(async (kind: HistoryTask, work: (signal: AbortSignal) => Promise<void>, again: () => void): Promise<boolean> => {
    running.current?.abort();
    const controller = new AbortController(); running.current = controller;
    setTask(kind); setProblem(null);
    try { await work(controller.signal); return !controller.signal.aborted; }
    catch (error) {
      if (controller.signal.aborted) return false;
      setProblem(error instanceof HistoryRefusal ? { task: kind, message: error.message, retry: null } : { task: kind, message: PROBLEMS[kind], retry: again });
      return false;
    } finally { if (running.current === controller) { running.current = null; setTask(null); } }
  }, []);

  const search = useCallback(async function again(filter: HistoryFilter): Promise<boolean> {
    wanted.current = filter;
    return run("search", async (signal) => {
      const page = await read(signal, { filter, cursor: null });
      if (!signal.aborted) { owed.current = null; openId.current = null; setOne(null); setView(firstView(filter, page)); }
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

  /** Reads again after a correction. `receiptId` is the receipt it touched. */
  async function refresh(receiptId?: string): Promise<boolean> {
    const filter = wanted.current; owed.current = { receiptId };
    return run("refresh", async (signal) => {
      const shown = openId.current;
      const [newest, corrected, open] = await Promise.all([read(signal, { filter, cursor: null }),
        receiptId ? loadOne(receiptId, signal) : null, shown && shown !== receiptId ? loadOne(shown, signal) : null]);
      if (signal.aborted) return;
      owed.current = null;
      const answers = [newest, corrected, open];
      setView((current) => withoutLostCosts(current?.filter === filter ? refreshedView(current, newest, corrected) : firstView(filter, newest), answers));
      const reopened = shown === receiptId ? corrected : open;
      if (shown && reopened && openId.current === shown) setOne(withoutLostCosts(firstView({ ...ALL_RECEIPTS, receiptId: shown }, reopened), answers));
    }, () => void refresh(receiptId));
  }

  function closeOne() {
    openId.current = null; setOne(null); setProblem(null);
    if (task === "one") running.current?.abort();
    if (owed.current) void refresh(owed.current.receiptId);
  }

  const shown = one ?? view;
  /** The costs of a receipt already on screen, or undefined when it is not there. */
  const knownCosts = (receiptId: string): KnownCosts | undefined => shown?.costs?.get(receiptId) ?? view?.costs?.get(receiptId);
  /** The costs of a receipt that is not on screen, such as one from a saved draft. */
  const readCosts = useCallback(async (receiptId: string, signal: AbortSignal): Promise<KnownCosts> => {
    const page = await loadOne(receiptId, signal);
    return page.costs === null ? "unread" : page.costs ?? [];
  }, [loadOne]);

  return { view: shown, single: one !== null, task, problem, search, older, openOne, closeOne, refresh, knownCosts, readCosts };
}
