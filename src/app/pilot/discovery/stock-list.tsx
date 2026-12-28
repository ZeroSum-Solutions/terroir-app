"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import type { WineSearch } from "@/domains/wine-knowledge/find-wines";
import { listWords } from "@/domains/wine-knowledge/plain-words";
import { SHORTLIST_LIMIT, type EvidenceFilter } from "./shortlist";
import { ReadAs, SearchLimits } from "./search-summary";
import { FILTER_OPTIONS, plural } from "./discovery-words";
import { WineRow, type WineRowActions } from "./wine-row";

type Props = WineRowActions & {
  stock: AdviceCandidate[]; visible: AdviceCandidate[]; nearest: AdviceCandidate[]; hidden: number; search: WineSearch | null;
  canFilter: boolean; selectionNotice: string; query: string; filter: EvidenceFilter;
  venue: string; stockTime: string | null; /** What the closed advice request still holds, in a word or two. */ adviceNote: string;
  onQuery: (value: string) => void; onFilter: (value: EvidenceFilter) => void; onRefresh: () => void; onAdvice: () => void;
  /** The advice request, and anything that has to be read before the wines. */ children: ReactNode;
};

/** How many wines are drawn at first, and with each press. A whole cellar at once makes a phone slow. */
const ROWS = 100;
const CHIP = "min-h-11 rounded-pill border px-md text-control font-medium focus-ring disabled:cursor-not-allowed disabled:border-rule disabled:bg-surface-sunken disabled:text-ink-disabled";
const chip = (on: boolean) => cn(CHIP, on ? "border-transparent bg-surface-inverse text-on-inverse" : "border-rule-strong bg-surface text-ink");

/** One search, then the wines in stock. Works whether or not advice is connected. */
export function StockList({ children, ...p }: Props) {
  const chosen = p.selectionIds.length;
  const missing = p.search?.nearest?.missing ?? [];
  const matches = new Map([...p.search?.matches ?? [], ...p.search?.nearest?.matches ?? []].map(m => [m.packageId, m]));
  const listed = `${p.filter} ${p.query}`;
  /** How far down one search and filter a person went. Another search starts at the top again. */
  const [reach, setReach] = useState({ listed, rows: ROWS });
  const rows = reach.listed === listed ? reach.rows : ROWS;
  const rest = p.visible.length - rows;
  const shown = missing.length
    ? `No match for ${listWords(missing, "or")}.${p.nearest.length ? ` ${plural(p.nearest.length, "wine comes", "wines come")} near.` : ""}` : rest > 0 ? `${plural(p.visible.length, "wine", "wines")} found, the first ${rows} shown.` : `${plural(p.visible.length, "wine", "wines")} shown.`;
  const status = p.adviceOn
    ? `${shown} ${chosen} of ${SHORTLIST_LIMIT} chosen for advice. ${p.selectionNotice || (chosen === SHORTLIST_LIMIT ? "Remove a chosen wine to add another." : "Filtering keeps your choices.")}`
    : shown;
  // With nothing searched, filtered or chosen, the heading already gives the number.
  const statusAdds = Boolean(p.search || p.filter !== "all" || p.selectionNotice || p.adviceOn && (chosen || p.adviceOpen));
  /** The wine a person opened or closed, for one search. Until they do, the best match of a search is the open one. */
  const [picked, setPicked] = useState<{ query: string; id: string | null } | null>(null);
  const openId = picked?.query === p.query ? picked.id : p.search ? p.visible[0]?.packageId ?? null : null;
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null), firstNew = useRef<number | null>(null);
  // The button moves below the new wines or goes, so the first new wine takes the focus.
  useEffect(() => {
    if (firstNew.current === null) return;
    list.current?.children[firstNew.current]?.querySelector("button")?.focus();
    firstNew.current = null;
  }, [rows]);
  const row = (c: AdviceCandidate) => <WineRow key={c.packageId} c={c} match={matches.get(c.packageId)} open={c.packageId === openId} onOpen={open => setPicked({ query: p.query, id: open ? c.packageId : null })} {...p} />;
  return <section aria-labelledby="discovery-stock-heading">
    <div className="relative">
      <Search size={22} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-md top-1/2 -translate-y-1/2 text-ink-soft" />
      <input ref={field} type="search" aria-label="Search wines in stock" aria-describedby="discovery-search-help" placeholder="Dish, taste or wine name" autoComplete="off" enterKeyHint="search" maxLength={200} value={p.query} disabled={p.busy} onChange={e => p.onQuery(e.target.value)}
        className={cn("h-14 w-full min-w-0 rounded-pill border border-edge bg-surface pl-12 text-body-lg font-medium text-ink focus-ring placeholder:text-ink-soft placeholder:opacity-100 disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-ink-disabled [&::-webkit-search-cancel-button]:hidden", p.query ? "pr-14" : "pr-md")} />
      {p.query ? <button type="button" aria-label="Clear search" disabled={p.busy} onClick={() => { p.onQuery(""); field.current?.focus(); }} className="absolute right-xs top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink focus-ring disabled:cursor-not-allowed disabled:text-ink-disabled"><X size={22} strokeWidth={2} aria-hidden="true" /></button> : null}
    </div>
    <p id="discovery-search-help" className="sr-only">A wine, vintage, grape, style or dish, such as “dry white” or “grilled lamb”.</p>
    {p.canFilter || p.adviceOn ? <div className="mt-xs flex flex-wrap gap-xs">
      {p.canFilter ? <span className="relative min-w-0 max-w-full">
        <select aria-label="Filter by wine facts" className={cn("peer field-sizing-content max-w-full appearance-none pr-9", chip(p.filter !== "all"))} value={p.filter} disabled={p.busy} onChange={e => p.onFilter(e.target.value as EvidenceFilter)}>
          {FILTER_OPTIONS.map(([value, label]) => <option key={value} value={value}>{value === "ready" && !p.adviceOn ? "Facts complete" : label}</option>)}
        </select>
        <ChevronDown size={18} aria-hidden="true" className={cn("pointer-events-none absolute right-sm top-1/2 -translate-y-1/2 peer-disabled:text-ink-disabled", p.filter === "all" ? "text-ink-soft" : "text-on-inverse")} />
      </span> : null}
      {p.adviceOn ? <button type="button" aria-expanded={p.adviceOpen} aria-controls="discovery-advice" onClick={p.onAdvice} className={chip(p.adviceOpen)}>Ask for advice{p.adviceNote ? ` · ${p.adviceNote}` : ""}</button> : null}
    </div> : null}
    {children}
    <div className="mt-xs flex items-center justify-between gap-sm">
      <div className="min-w-0">
        <h2 id="discovery-stock-heading" className="text-control font-semibold">In stock · {plural(p.stock.length, "wine", "wines")}</h2>
        {/* The app header names the place. Without one, this line does. */}
        <p className="text-ledger text-ink-soft"><span className="[.app-shell:has([data-has-venue=true])_&]:sr-only">{p.venue}. </span>{p.stockTime ? `Stock as of ${p.stockTime}. ` : null}{p.stock.length ? "Looking here doesn’t reserve a bottle." : null}</p>
      </div>
      <button type="button" disabled={p.busy || p.blocked} onClick={p.onRefresh} className="min-h-11 shrink-0 rounded-pill px-xs text-body-sm font-medium underline underline-offset-4 focus-ring disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">Refresh stock</button>
    </div>
    <p role="status" aria-atomic="true" className={statusAdds ? "mt-3xs text-control text-ink-soft" : "sr-only"}>{status}</p>
    {p.search ? <ReadAs search={p.search} /> : null}
    <div ref={list} className="mt-3xs">{p.visible.slice(0, rows).map(row)}</div>
    {rest > 0 ? <PressButton className="mt-md" onClick={() => { firstNew.current = rows; setReach({ listed, rows: rows + ROWS }); }}>Show {Math.min(rest, ROWS)} more</PressButton> : null}
    {!p.stock.length ? <p className="mt-sm">No wines are in stock here right now.</p>
      : p.hidden ? <p className="mt-sm">{plural(p.hidden, "wine in stock matches", "wines in stock match")} this search, but the wine facts filter hides {p.hidden === 1 ? "it" : "them"}. Choose “All wines” in the filter to see {p.hidden === 1 ? "it" : "them"}.</p>
      : !p.visible.length && !p.nearest.length ? <p className="mt-sm">No wines match this search{p.canFilter ? " and filter" : ""}.{p.adviceOn ? " Your chosen wines are unchanged." : ""}</p> : null}
    {p.nearest.length ? <section aria-labelledby="discovery-nearest-heading" className="mt-md">
      <h3 id="discovery-nearest-heading" className="font-serif text-subheading">Nearest wines, not {listWords(missing, "or")}</h3>
      <p className="mt-3xs text-control text-ink-soft">These fit the rest of the search. Check the vintage and size of each one.</p>
      <div className="mt-3xs">{p.nearest.map(row)}</div>
    </section> : null}
    {p.search ? <SearchLimits search={p.search} stock={p.stock} /> : null}
    {p.stock.length ? <p className="mt-md text-ledger text-ink-soft">Wine facts are what your team recorded from a label, tasting or producer document, with the date they noted it.{p.search ? "" : " Wines are listed A to Z until you search."}</p> : null}
  </section>;
}
