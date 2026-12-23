"use client";

import { useEffect, useRef, useState } from "react";
import type { ListPage, ListView } from "@/domains/pilot/list/contract";
import type { MarginRow } from "@/domains/pilot/pricing/contract";
import { clearSetupStorage, useAnswerGuard } from "../setup/setup-api";
import { accessLost, readListPage, readMargins, type VenueChoice } from "./list-api";
import { forgetOtherAccounts } from "./pending";
import { useMinuteRead } from "./use-minute-read";

export type Problem = { status: number; message: string };
/** One page with the view and search it answers and the access check it belongs to. */
type Held = { page: ListPage; view: ListView; search: string; checks: number };
const ROLE_CHANGED = "Your role here changed, so what was open was closed.";
/** Whether this answer was given to someone who may do less here than the one before it. */
const smallerRole = (before: ListPage, now: ListPage) => (before.list.canEdit && !now.list.canEdit) || (before.prices.canEdit && !now.prices.canEdit);
/** Two answers that show the same thing, whenever each was read. */
const sameAnswer = (one: ListPage, two: ListPage) => JSON.stringify({ ...one, prices: { ...one.prices, readAt: "" } }) === JSON.stringify({ ...two, prices: { ...two.prices, readAt: "" } });
const sameRole = (one: ListPage, two: ListPage) => one.accountId === two.accountId && one.list.canEdit === two.list.canEdit && one.prices.canEdit === two.prices.canEdit;
/** The pages before with the next one after them. */
function joined(before: ListPage, next: ListPage): ListPage {
  const known = new Set(before.list.wines.map((row) => row.packageId));
  return { ...next, list: { ...next.list, wines: [...before.list.wines, ...next.list.wines.filter((row) => !known.has(row.packageId))] },
    prices: { ...next.prices, prices: [...before.prices.prices, ...next.prices.prices.filter((item) => !known.has(item.packageId))] } };
}
const LONGEST_TIMER = 2_147_483_647;

/**
 * Reads the list and keeps what it read only while it is still true: refused access clears everything at once, a
 * failed change of view or search never leaves the other list on screen, a smaller role takes everything opened and
 * read before it away, margins leave the screen as soon as access is being checked again, and a planned price that
 * starts is read again at its moment. `confirmed` is false from a new check of access until an answer to it: no money
 * is shown meanwhile. `onLost` closes what is open, with words when the rest of the page stays.
 */
export function useListPage(venue: VenueChoice, checks: number, onLost: (why?: string) => void) {
  const { businessId, venueId } = venue;
  const [view, setView] = useState<ListView>("listed");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [reload, setReload] = useState(0);
  const [held, setHeld] = useState<Held | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [margins, setMargins] = useState<{ page: ListPage; checks: number; rows: MarginRow[] } | null>(null);
  const [marginsBusy, setMarginsBusy] = useState(false);
  const answerGuard = useAnswerGuard();
  const latest = useRef<{ held: Held | null; checks: number; reload: number }>({ held: null, checks, reload });
  const lostRef = useRef(onLost);
  /** How many reads of more wines or margins are on their way: the read of every minute leaves those alone. */
  const busy = useRef(0);
  useEffect(() => { latest.current = { held, checks, reload }; lostRef.current = onLost; }, [held, checks, reload, onLost]);

  function lost(sent: Problem) {
    setHeld(null);
    setMargins(null);
    setProblem({ status: sent.status, message: sent.message });
    lostRef.current();
  }

  /** Someone else, or the same person with a smaller role: nothing opened before stays open. */
  function closeForRole(now: ListPage) {
    const before = latest.current.held?.page;
    if (before && before.accountId !== now.accountId) lostRef.current();
    else if (before && smallerRole(before, now)) lostRef.current(ROLE_CHANGED);
  }

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setLoading(true);
      setMargins(null);
      const sent = await readListPage({ businessId, venueId }, { view, search }, controller.signal);
      if (controller.signal.aborted) return;
      setLoading(false);
      if (!sent.ok) {
        if (accessLost(sent)) return lost(sent);
        setProblem({ status: sent.status, message: sent.message });
        // The rows on screen answer another view or search: showing them here would name them wrongly.
        setHeld((now) => now && now.view === view && now.search === search ? now : null);
        return;
      }
      clearSetupStorage(sent.data.accountId);
      forgetOtherAccounts(sent.data.accountId);
      closeForRole(sent.data);
      setProblem(null);
      setHeld({ page: sent.data, view, search, checks });
    })();
    return () => controller.abort();
  }, [businessId, venueId, view, search, reload, checks]);

  const refresh = () => setReload((value) => value + 1);

  useEffect(() => {
    if (!held) return;
    const { prices } = held.page, starts = prices.prices.flatMap((item) => item.next ? [Date.parse(item.next.from)] : []);
    if (starts.length === 0) return;
    // Both moments come from the server, so a wrong clock on this device changes nothing.
    const timer = setTimeout(() => setReload((value) => value + 1), Math.min(Math.max(Math.min(...starts) - Date.parse(prices.readAt), 0) + 1000, LONGEST_TIMER));
    return () => clearTimeout(timer);
  }, [held]);

  /** The same wines again, page by page. What did not change stays exactly as it is, margins too. */
  useMinuteRead(held !== null, async () => {
    const from = held!, at = latest.current, current = answerGuard();
    const outdated = () => !current() || busy.current > 0 || latest.current.held !== from || latest.current.checks !== at.checks || latest.current.reload !== at.reload;
    if (busy.current > 0 || loading) return;
    let page: ListPage | null = null;
    do {
      const sent = await readListPage(venue, { view: from.view, search: from.search, ...(page ? { after: page.list.nextCursor! } : {}) });
      if (outdated()) return;
      if (!sent.ok) {
        if (accessLost(sent)) return lost(sent);
        setMargins(null);
        return setProblem({ status: sent.status, message: sent.message });
      }
      if (page && !sameRole(page, sent.data)) return refresh();
      page = page ? joined(page, sent.data) : sent.data;
    } while (page.list.nextCursor && page.list.wines.length < from.page.list.wines.length);
    setProblem(null);
    if (from.checks === at.checks && sameAnswer(from.page, page)) return;
    closeForRole(page);
    setHeld({ ...from, page, checks: at.checks });
  });

  async function more() {
    if (!held?.page.list.nextCursor) return;
    const from = held, current = answerGuard();
    busy.current += 1;
    setLoading(true);
    setMargins(null);
    const sent = await readListPage(venue, { view: from.view, search: from.search, after: from.page.list.nextCursor! });
    busy.current -= 1;
    if (!current() || latest.current.held !== from) return;
    setLoading(false);
    if (!sent.ok) return accessLost(sent) ? lost(sent) : setProblem({ status: sent.status, message: sent.message });
    if (sent.data.accountId !== from.page.accountId) return lost({ status: 403, message: "Your access changed. Open the wine list again." });
    if (!sameRole(from.page, sent.data)) {
      // The pages were read in two different roles: none of them is kept.
      setHeld(null);
      if (smallerRole(from.page, sent.data)) lostRef.current(ROLE_CHANGED);
      return refresh();
    }
    setHeld({ ...from, page: joined(from.page, sent.data) });
  }

  /** Gives a message when margins can't be shown. */
  async function showMargins(): Promise<string | null> {
    if (!held) return null;
    busy.current += 1;
    const from = held, at = latest.current, current = answerGuard();
    setMarginsBusy(true);
    const sent = await readMargins({ ...venue, accountId: from.page.accountId }, from.page.list.wines.map((row) => row.packageId));
    busy.current -= 1;
    if (!current()) return null;
    setMarginsBusy(false);
    // Access was checked again, or the list read again, while this was on its way: these figures belong to before that.
    if (latest.current.held !== from || latest.current.checks !== at.checks || latest.current.reload !== at.reload) return null;
    if (sent.ok) { setMargins({ page: from.page, checks: at.checks, rows: sent.data }); return null; }
    if (sent.status === 403 && sent.code === "LIST_COST_DENIED") setHeld({ ...from, page: { ...from.page, canSeeMargin: false } });
    else if (accessLost(sent)) { lost(sent); return null; }
    return `Margins couldn't be shown. ${sent.message}`;
  }

  const page = held?.page ?? null;
  return {
    page, problem, loading, view, setView, typed, setTyped, refresh, more, showMargins, marginsBusy, lost, confirmed: held === null || held.checks === checks,
    /** Reading this page again right now: nothing about cost is on screen meanwhile. */
    margins: margins && margins.page === page && margins.checks === checks ? margins.rows : null, searched: (held?.search ?? "") !== "",
  };
}
