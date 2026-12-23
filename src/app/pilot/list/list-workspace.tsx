"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { LIST_SEARCH_LIMIT, type ListChangeResult, type ListPage, type ListRow, type ListView } from "@/domains/pilot/list/contract";
import type { MarginRow, PriceSeries } from "@/domains/pilot/pricing/contract";
import { CARD, clearSetupStorage, INPUT, PRIMARY_LINK, useAnswerGuard } from "../setup/setup-api";
import { readListPage, readMargins, readPrices, type VenueChoice } from "./list-api";
import { PutBackDialog, RemoveDialog, ReplaceForm } from "./list-changes";
import { PriceEditor } from "./price-editor";
import type { PricedWine } from "./price-form";
import { WineRows, type RowAction } from "./wine-rows";

const SELECT_LIMIT = 20;
type Problem = { status: number; message: string };
type Open =
  | { kind: "prices"; wines: PricedWine[]; prices: PriceSeries[]; offers?: PriceSeries[] }
  | { kind: "replace" | "remove" | "put_back"; row: ListRow };

export function ListWorkspace({ venue, checks }: { venue: VenueChoice; checks: number }) {
  const { businessId, venueId } = venue;
  const [view, setView] = useState<ListView>("listed");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [reload, setReload] = useState(0);
  const [page, setPage] = useState<ListPage | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState<{ text: string; alert: boolean } | null>(null);
  const [selected, setSelected] = useState<Map<string, ListRow>>(new Map());
  const [margins, setMargins] = useState<{ page: ListPage; rows: MarginRow[] } | null>(null);
  const [marginsBusy, setMarginsBusy] = useState(false);
  const answerGuard = useAnswerGuard();
  const top = useRef<HTMLDivElement>(null);
  const latest = useRef<ListPage | null>(null);
  useEffect(() => { latest.current = page; }, [page]);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setLoading(true);
      const sent = await readListPage({ businessId, venueId }, { view, search }, controller.signal);
      if (controller.signal.aborted) return;
      setLoading(false);
      if (!sent.ok) {
        // Access that ended takes the figures off the screen; a lost connection leaves them, and says so.
        if (sent.status === 401 || sent.status === 403) { setPage(null); setOpen(null); }
        setProblem({ status: sent.status, message: sent.message });
        return;
      }
      clearSetupStorage(sent.data.accountId);
      setProblem(null);
      setPage(sent.data);
      setSelected((chosen) => new Map([...chosen].filter(([, row]) => sent.data.list.canEdit && row.removedAt === null)));
    })();
    return () => controller.abort();
  }, [businessId, venueId, view, search, reload, checks]);

  const refresh = () => setReload((value) => value + 1);
  function finish(text: string, alert = false) {
    setOpen(null);
    setSelected(new Map());
    setNotice({ text, alert });
    refresh();
    top.current?.focus();
  }

  async function more() {
    if (!page?.list.nextCursor) return;
    const from = page, current = answerGuard();
    setLoading(true);
    const sent = await readListPage(venue, { view: from.list.view, search, after: from.list.nextCursor! });
    if (!current()) return;
    setLoading(false);
    if (!sent.ok) return setProblem({ status: sent.status, message: sent.message });
    if (latest.current !== from) return;
    setPage({ ...sent.data, list: { ...sent.data.list, wines: [...from.list.wines, ...sent.data.list.wines] }, prices: { ...sent.data.prices, prices: [...from.prices.prices, ...sent.data.prices.prices] } });
  }

  async function showMargins(from: ListPage) {
    const current = answerGuard();
    setMarginsBusy(true);
    const sent = await readMargins(venue, from.list.wines.map((row) => row.packageId));
    if (!current()) return;
    setMarginsBusy(false);
    if (sent.ok) setMargins({ page: from, rows: sent.data });
    else setNotice({ text: `Margins couldn't be shown. ${sent.message}`, alert: true });
  }

  async function openPrices(wines: ListRow[]) {
    if (!page) return;
    const current = answerGuard();
    const ids = wines.map((row) => row.packageId), shown = new Set(page.list.wines.map((row) => row.packageId));
    // Wines chosen in an earlier search are not on this page, so their prices are read now.
    const sent = ids.every((id) => shown.has(id)) ? { ok: true as const, data: page.prices.prices } : await readPrices(venue, ids);
    if (!current()) return;
    if (!sent.ok) return setNotice({ text: sent.message, alert: true });
    setNotice(null);
    setOpen({ kind: "prices", wines, prices: sent.data.filter((item) => ids.includes(item.packageId)) });
  }

  /** After a replacement the old wine's prices are offered for the new one. Nothing is copied until a person saves. */
  async function replaced(result: ListChangeResult, old: ListRow) {
    const offers = page?.prices.prices.filter((item) => item.packageId === old.packageId && item.current && item.current.amountMinor !== null) ?? [];
    finish(`Replaced. ${result.wine.producer} ${result.wine.wine} is on the list.`);
    if (offers.length === 0 || !page?.prices.currency) return;
    const current = answerGuard();
    const own = await readPrices(venue, [result.wine.packageId]);
    if (!current()) return;
    if (own.ok) setOpen({ kind: "prices", wines: [{ ...result.wine, approvalId: result.approvalId }], prices: own.data, offers });
    else setNotice({ text: "Replaced. The old prices couldn't be offered just now; set the new wine's prices from the list.", alert: true });
  }

  function act(action: RowAction, row: ListRow) {
    setNotice(null);
    if (action === "prices") void openPrices([row]);
    else setOpen({ kind: action, row });
  }
  function select(row: ListRow, on: boolean) {
    const next = new Map(selected);
    if (on) next.set(row.packageId, row); else next.delete(row.packageId);
    if (next.size > SELECT_LIMIT) return setNotice({ text: `Set prices for up to ${SELECT_LIMIT} wines at a time.`, alert: true });
    setSelected(next);
  }

  if (!page) {
    if (!problem) return <p role="status" className="text-control text-ink-soft">Loading the wine list…</p>;
    return (
      <div className={CARD}>
        <p role="alert" className="text-control text-risk-ink">{problem.message}</p>
        {problem.status === 401 ? <Link href="/login" className={`mt-md ${PRIMARY_LINK}`}>Sign in</Link>
          : problem.status === 403 ? <Link href="/pilot" className={`mt-md ${PRIMARY_LINK}`}>Choose another venue</Link>
            : <PressButton className="mt-md" busy={loading} onClick={refresh}>Try again</PressButton>}
      </div>
    );
  }
  const { list, prices, accountId } = page;
  const shared = { account: accountId, venue, onClose: () => setOpen(null), onStale: (text: string) => finish(text, true) };
  const visibleMargins = margins?.page === page ? margins.rows : null;
  const editing = open?.kind === "prices" || open?.kind === "replace";
  return (
    <div className="grid gap-lg">
      <div ref={top} tabIndex={-1} className="focus-ring">
        <p className="text-control text-ink-soft break-words">{page.businessName}, {page.venueName}</p>
        {notice ? <p role={notice.alert ? "alert" : "status"} className={`mt-xs text-control ${notice.alert ? "text-risk-ink" : ""}`}>{notice.text}</p> : null}
        {problem ? <p role="alert" className="mt-xs text-control text-risk-ink">This list may be out of date. {problem.message}</p> : null}
      </div>
      {open?.kind === "prices" && prices.currency ? <PriceEditor account={accountId} venue={venue} wines={open.wines} prices={open.prices} offers={open.offers} currency={prices.currency} timeZone={prices.timeZone}
        onClose={() => setOpen(null)} onSaved={finish} onListChanged={(text) => finish(text, true)} /> : null}
      {open?.kind === "replace" ? <ReplaceForm {...shared} row={open.row} onDone={(result) => void replaced(result, open.row)} /> : null}
      {open?.kind === "remove" ? <RemoveDialog {...shared} row={open.row} onDone={(result) => finish(`${result.wine.wine} is off the list. Its bottles stay in stock.`)} /> : null}
      {open?.kind === "put_back" ? <PutBackDialog {...shared} row={open.row} onDone={(result) => finish(`${result.wine.wine} is back on the list.`)} /> : null}

      {editing ? null : <>
        {list.canEdit && prices.currency === null ? <div className={CARD}><p className="text-control">Choose this venue&apos;s currency before you add prices.</p>
          <Link href="/pilot/setup" className="mt-xs inline-flex min-h-11 items-center text-control underline focus-ring">Open setup</Link></div> : null}
        <div className="grid gap-sm">
          <label className="block text-control">Search the list<input type="search" className={INPUT} maxLength={LIST_SEARCH_LIMIT} value={typed} placeholder="Producer, wine, vintage or size" onChange={(event) => setTyped(event.target.value)} /></label>
          {list.canEdit ? (
            <div className="flex flex-wrap gap-sm" role="group" aria-label="Which wines">
              <PressButton size="sm" aria-pressed={view === "listed"} tone={view === "listed" ? "primary" : "secondary"} onClick={() => setView("listed")}>On the list</PressButton>
              <PressButton size="sm" aria-pressed={view === "removed"} tone={view === "removed" ? "primary" : "secondary"} onClick={() => setView("removed")}>Removed</PressButton>
            </div>
          ) : null}
          <p role="status" className="text-control text-ink-soft">{loading ? "Looking…" : `${list.total} ${list.total === 1 ? "wine" : "wines"}`}</p>
          <div className="flex flex-wrap gap-sm">
            {selected.size > 0 && prices.currency ? <PressButton tone="primary" onClick={() => void openPrices([...selected.values()])}>Set prices for {selected.size} {selected.size === 1 ? "wine" : "wines"}</PressButton> : null}
            {page.canSeeMargin && list.view === "listed" && list.wines.length > 0 && !visibleMargins ? <PressButton busy={marginsBusy} onClick={() => void showMargins(page)}>Show margins</PressButton> : null}
          </div>
          {visibleMargins ? <p className="text-caption text-ink-soft">Margin is the list price less the latest recorded cost. It is not what you earned on sales.</p> : null}
        </div>
        {list.wines.length === 0 ? <Empty list={list} searched={search !== ""} />
          : <WineRows page={page} margins={visibleMargins} selected={new Set(selected.keys())} onSelect={select} onAction={act} />}
        {list.nextCursor ? <div><PressButton busy={loading} onClick={() => void more()}>Show more wines</PressButton></div> : null}
      </>}
    </div>
  );
}

function Empty({ list, searched }: { list: ListPage["list"]; searched: boolean }) {
  if (searched) return <p className="text-control">No wine matches that search. Try fewer words.</p>;
  if (list.view === "removed") return <p className="text-control">No wine was removed from this list.</p>;
  return <div className={CARD}><p className="text-control">There are no wines on this list yet.</p>{list.canEdit ? <Link href="/pilot/setup" className={`mt-md ${PRIMARY_LINK}`}>Add wines</Link> : null}</div>;
}
