"use client";

import { useEffect, useRef, useState } from "react";
import { LIST_REFUSALS, type ListPage, type ListView } from "@/domains/pilot/list/contract";
import type { MarginRow, PriceSeries } from "@/domains/pilot/pricing/contract";
import { clearSetupStorage } from "../setup/setup-api";
import { accessLost, OTHER_ANSWER, readListPage, readMargins, readOwnerPrices, type VenueChoice } from "./list-api";
import { forgetOtherAccounts } from "./pending";
import type { PriceSheet } from "./price-editor";
import { EVERY_MS, useReading } from "./use-reading";

export type Problem = { status: number; message: string };
/** Everything the page shows, read together: every page of the list, the margins, and the prices of the open form. */
type Reading = { page: ListPage; view: ListView; search: string; margins: MarginRow[] | null; form: PriceSheet | null; formPrices: PriceSeries[] };
type Tell = { /** What is open must close, with words when the rest of the page stays. */ closed: (why?: string) => void; note: (text: string) => void };
const ROLE_CHANGED = "Your role here changed, so what was open was closed.";

const rights = (page: ListPage) => [page.list.canEdit, page.prices.canEdit, page.canSeeMargin];
const sameRole = (one: ListPage, two: ListPage) => one.accountId === two.accountId && String(rights(one)) === String(rights(two));
/** Whether someone else is answered now, or the same person who may do less than before. */
const less = (before: ListPage, now: ListPage) => before.accountId !== now.accountId || rights(before).some((had, index) => had && !rights(now)[index]);
/** Two answers that show the same thing, whenever each was read. */
const sameAnswer = (one: ListPage, two: ListPage) => JSON.stringify({ ...one, prices: { ...one.prices, readAt: "" } }) === JSON.stringify({ ...two, prices: { ...two.prices, readAt: "" } });
/** The pages before with the next one after them. */
function joined(before: ListPage, next: ListPage): ListPage {
  const known = new Set(before.list.wines.map((row) => row.packageId));
  return { ...next, list: { ...next.list, wines: [...before.list.wines, ...next.list.wines.filter((row) => !known.has(row.packageId))] },
    prices: { ...next.prices, prices: [...before.prices.prices, ...next.prices.prices.filter((item) => !known.has(item.packageId))] } };
}
/** Both moments come from the server, so a wrong clock on this device changes nothing. */
const untilNextStart = (series: PriceSeries[], readAt: string) => Math.min(EVERY_MS, ...series.flatMap((item) => item.next ? [Math.max(Date.parse(item.next.from) - Date.parse(readAt), 0) + 1000] : []));

/**
 * The one owner of what the wine list shows. There is a single way to read, whatever was asked: every page that is
 * open, then the prices of the open form, then margins, and all of it replaces what was there at once. An answer for
 * someone who may do less, or a refusal, takes everything read before it away before anything else is asked.
 */
export function useListPage(venue: VenueChoice, form: PriceSheet | null, tell: Tell) {
  const [view, setView] = useState<ListView>("listed");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [reading, setReading] = useState<Reading | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const held = useRef<Reading | null>(null);
  /** What the next reading must bring: how many wines at least, margins when a person asked, and none after a refusal. */
  const wanted = useRef({ wines: 0, margins: false, costsRefused: false });
  const latest = useRef({ form, tell });
  useEffect(() => { latest.current = { form, tell }; });

  const keep = (next: Reading | null) => { held.current = next; setReading(next); };
  function drop(why?: string) {
    keep(null);
    latest.current.tell.closed(why);
  }
  function refused(sent: Problem): "stop" {
    drop();
    setProblem({ status: sent.status, message: sent.message });
    return "stop";
  }
  function failed(sent: Problem): "failed" | "stop" {
    if (accessLost(sent)) return refused(sent);
    wanted.current.margins = false;
    setProblem({ status: sent.status, message: sent.message });
    // Rows that answer another view or search would be named wrongly here.
    keep(held.current?.view === view && held.current.search === search ? { ...held.current, margins: null } : null);
    return held.current ? "failed" : "stop";
  }

  async function read(newest: () => boolean, unsure: boolean, restarted = false): Promise<number | "failed" | "stop"> {
    if (unsure) wanted.current.margins = false;
    let page: ListPage | null = null, open = form;
    do {
      const sent = await readListPage(venue, { view, search, ...(page ? { after: page.list.nextCursor! } : {}) });
      if (!newest()) return "stop";
      if (!sent.ok) return failed(sent);
      const now = sent.data, before = held.current?.page;
      if (before && less(before, now)) {
        open = null;
        drop(before.accountId === now.accountId ? ROLE_CHANGED : undefined);
      }
      // Pages read in two roles are never shown together.
      if (page && !sameRole(page, now)) return restarted ? refused(OTHER_ANSWER) : read(newest, unsure, true);
      clearSetupStorage(now.accountId);
      forgetOtherAccounts(now.accountId);
      page = page ? joined(page, now) : now;
    } while (page.list.nextCursor && page.list.wines.length < wanted.current.wines);
    const asked = { ...venue, accountId: page.accountId };

    let formPrices: PriceSeries[] = [];
    // A form that was closed since this began is not part of the reading any more, whatever its prices would say.
    if (latest.current.form !== open) open = null;
    if (open) {
      const sent = await readOwnerPrices(asked, open.wines.map((wine) => wine.packageId));
      if (!newest()) return "stop";
      const closed = latest.current.form !== open;
      if (!sent.ok && (accessLost(sent) || !closed)) return failed(sent);
      if (sent.ok) formPrices = sent.data;
      // A price is never deleted, so a wine that had one and has none now is not on the list any more.
      const left = open.prices.some((item) => item.newestPriceId !== null && !formPrices.some((now) => now.packageId === item.packageId));
      if (left && !closed) latest.current.tell.closed(LIST_REFUSALS.LIST_CHANGED.message);
    }

    if (wanted.current.costsRefused) page = { ...page, canSeeMargin: false };
    let margins: MarginRow[] | null = null;
    const before = held.current, still = !unsure && before?.margins && sameAnswer(before.page, page);
    if (page.canSeeMargin && (wanted.current.margins || still)) {
      const sent = await readMargins(asked, page.list.wines.map((row) => row.packageId));
      if (!newest()) return "stop";
      wanted.current.margins = false;
      if (sent.ok) margins = sent.data;
      else {
        const costs = sent.status === 403 && sent.code === "LIST_COST_DENIED";
        if (accessLost(sent) && !costs) return refused(sent);
        if (costs) drop();
        latest.current.tell.note(`Margins couldn't be shown. ${sent.message}`);
        if (costs) {
          wanted.current.costsRefused = true;
          return read(newest, unsure);
        }
      }
    }
    wanted.current = { wines: page.list.wines.length, margins: false, costsRefused: false };
    setProblem(null);
    keep({ page, view, search, margins, form: open, formPrices });
    return untilNextStart([...page.prices.prices, ...formPrices], page.prices.readAt);
  }
  const { loading, confirmed, again, stop } = useReading(read);

  useEffect(() => {
    const next = typed.trim();
    if (next === search) return;
    const timer = setTimeout(() => { wanted.current.wines = 0; setSearch(next); again(); }, 250);
    return () => clearTimeout(timer);
  }, [typed, search, again]);

  const page = reading?.page ?? null, sure = page === null || confirmed;
  return {
    page, problem, loading, view, typed, setTyped, again, confirmed: sure,
    setView: (next: ListView) => { if (next === view) return; wanted.current.wines = 0; setView(next); again(); },
    more: () => { wanted.current.wines = (page?.list.wines.length ?? 0) + 1; again(); },
    showMargins: () => { wanted.current.margins = true; again(); },
    /** Access was refused by an answer to something else than this reading. */
    lost: (sent: Problem) => { refused(sent); stop(); },
    margins: confirmed && !loading ? reading?.margins ?? null : null, searched: (reading?.search ?? "") !== "",
    /** The open form's prices as last read, and whether that is how they are now. */
    formPrices: form === null ? [] : reading?.form === form ? reading.formPrices : form.prices, formOld: !sure || problem !== null,
  };
}
