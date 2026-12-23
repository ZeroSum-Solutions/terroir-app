"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { LIST_SEARCH_LIMIT, type ListChangeAnswer, type ListPage, type ListRow } from "@/domains/pilot/list/contract";
import { COST_TAX_WORDS } from "@/domains/pilot/pricing/margin";
import { CARD, INPUT, PRIMARY_LINK, useAnswerGuard } from "../setup/setup-api";
import { accessLost, findTarget, readOwnerPrices, type Asked, type VenueChoice } from "./list-api";
import { PutBackDialog, RemoveDialog } from "./list-changes";
import type { Ended, Kept } from "./pending";
import { PriceEditor, type PriceSheet } from "./price-editor";
import { ReplaceForm } from "./replace-form";
import { UnclearNotice } from "./unclear-notice";
import { useListPage } from "./use-list-page";
import { usePendingChange } from "./use-pending-change";
import { WineRows, type RowAction } from "./wine-rows";

const SELECT_LIMIT = 20;
const ALREADY_SAVED = "That was already saved the first time. The list below shows how it is now.";
/** What is open keeps everything it was opened with; `id` starts each one fresh. */
type Open = { id: number } & ({ kind: "prices"; sheet: PriceSheet } | { kind: "replace" | "remove" | "put_back"; asked: Asked; row: ListRow; prices: ListPage["prices"] });

export function ListWorkspace({ venue }: { venue: VenueChoice }) {
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState<{ text: string; alert: boolean } | null>(null);
  const [selected, setSelected] = useState<Map<string, ListRow>>(new Map());
  const answerGuard = useAnswerGuard();
  const top = useRef<HTMLDivElement>(null);
  /** Grows whenever something opens, closes or is asked for, so a late answer never replaces what the person opened since. */
  const turn = useRef(0);

  const close = () => { turn.current += 1; setOpen(null); };
  const list = useListPage(venue, open?.kind === "prices" ? open.sheet : null, {
    closed: (why) => { close(); setSelected(new Map()); setNotice(why ? { text: why, alert: true } : null); },
    note: (text) => setNotice({ text, alert: true }),
  });
  const { page, problem, loading, view, confirmed } = list;
  const canEdit = page?.list.canEdit ?? false;
  const asked = page ? { ...venue, accountId: page.accountId } : null;
  const { pending, tried, again } = usePendingChange(canEdit ? asked : null, answered);

  /** Every change that was sent has the list read again by itself, whatever its answer. */
  function finish(text: string, alert = false) {
    close();
    setSelected(new Map());
    setNotice({ text, alert });
    top.current?.focus();
  }
  /** The page now shows the kept request. */
  function becameUnclear() {
    close();
    setNotice(null);
    top.current?.focus();
  }
  const refused = (refusal: { status: number; code: string; message: string }) =>
    refusal.status === 401 || refusal.code === "LIST_OTHER_ACCOUNT" || refusal.code === "LIST_OTHER_ANSWER" ? list.lost(refusal) : finish(refusal.message, true);

  function openSheet(sheet: PriceSheet) {
    turn.current += 1;
    setOpen({ id: turn.current, kind: "prices", sheet });
  }

  async function openPrices(wines: ListRow[]) {
    if (!page || !asked || !page.prices.currency) return;
    const { currency, timeZone } = page.prices, current = answerGuard(), mine = turn.current += 1;
    const ids = wines.map((row) => row.packageId), shown = new Set(page.list.wines.map((row) => row.packageId));
    // Wines chosen in an earlier search are not on this page, so their prices are read now.
    const sent = ids.every((id) => shown.has(id)) ? { ok: true as const, data: page.prices.prices } : await readOwnerPrices(asked, ids);
    if (!current() || turn.current !== mine) return;
    if (!sent.ok) return accessLost(sent) ? list.lost(sent) : setNotice({ text: sent.message, alert: true });
    setNotice(null);
    openSheet({ asked, wines, prices: sent.data.filter((item) => ids.includes(item.packageId)), currency, timeZone });
    if (!ids.every((id) => shown.has(id))) list.again();
  }

  /**
   * After a replacement the old wine's last prices are offered for the new one. Only they come from the read that also
   * answers for wines off the list. The new wine's own price is asked as for any other, and only while this very
   * replacement is still what puts it on the list. Nothing is copied until a person saves.
   */
  async function replaced(result: ListChangeAnswer, from: { asked: Asked; row: ListRow; prices: ListPage["prices"] }) {
    const { currency, timeZone } = from.prices, name = `${result.wine.producer} ${result.wine.wine}`;
    finish(`Replaced. ${name} is on the list.`);
    if (!currency) return;
    const current = answerGuard(), mine = turn.current, newest = () => current() && turn.current === mine;
    const old = await readOwnerPrices(from.asked, [from.row.packageId], true);
    if (!newest()) return;
    const offers = old.ok ? old.data.filter((item) => item.current && item.current.amountMinor !== null) : [];
    if (old.ok && offers.length === 0) return;
    const target = old.ok ? await findTarget(from.asked, { ...result.wine, vintageYear: result.wine.vintageYear ?? undefined }) : old;
    if (!newest()) return;
    if (target.ok && (target.data.state !== "listed" || target.data.approvalId !== result.approvalId)) return setNotice({ text: `Replaced. Someone changed ${name} on the list since, so the old prices aren't offered.`, alert: true });
    const own = target.ok ? await readOwnerPrices(from.asked, [result.wine.packageId]) : target;
    if (!newest()) return;
    if (own.ok) openSheet({ asked: from.asked, wines: [{ ...result.wine, approvalId: result.approvalId }], prices: own.data, offers, currency, timeZone });
    else if (accessLost(own)) list.lost(own);
    else setNotice({ text: "Replaced. The old prices couldn't be offered just now; set the new wine's prices from the list.", alert: true });
  }

  /** An answer given again tells what was saved then, not how the list is now, so it says only that. */
  function changed(answer: ListChangeAnswer, from?: { asked: Asked; row: ListRow; prices: ListPage["prices"] }) {
    if (answer.replayed) return finish(ALREADY_SAVED);
    if (answer.kind === "remove") return finish(`${answer.wine.wine} is off the list. Its bottles stay in stock.`);
    if (answer.kind === "put_back") return finish(`${answer.wine.wine} is back on the list.`);
    if (from) return void replaced(answer, from);
    finish(`Replaced. ${answer.wine.producer} ${answer.wine.wine} is on the list. Check its prices.`);
  }
  const priced = (replayed: boolean, later: boolean) => finish(replayed ? ALREADY_SAVED : later ? "Saved. The new prices start at the time you chose." : "Prices saved.");
  function answered(kept: Kept, outcome: Ended) {
    if (outcome.state === "refused") return refused(outcome);
    if (outcome.state === "changed") return changed(outcome.answer);
    priced(outcome.answer.replayed, kept.kind === "prices" && kept.request.lines.some((line) => line.startsAt !== null));
  }

  function act(action: RowAction, row: ListRow) {
    if (!page || !asked) return;
    setNotice(null);
    if (action === "prices") return void openPrices([row]);
    turn.current += 1;
    setOpen({ id: turn.current, kind: action, asked, row, prices: page.prices });
  }
  function select(row: ListRow, on: boolean) {
    const next = new Map(selected);
    if (on) next.set(row.packageId, row); else next.delete(row.packageId);
    if (next.size > SELECT_LIMIT) return setNotice({ text: `Set prices for up to ${SELECT_LIMIT} wines at a time.`, alert: true });
    setSelected(next);
  }

  if (!page && !open) {
    if (!problem) return <p role="status" className="text-control text-ink-soft">Loading the wine list…</p>;
    return (
      <div className={CARD}>
        <p role="alert" className="text-control text-risk-ink">{problem.message}</p>
        {problem.status === 401 ? <Link href="/login" className={`mt-md ${PRIMARY_LINK}`}>Sign in</Link>
          : problem.status === 403 ? <Link href="/pilot" className={`mt-md ${PRIMARY_LINK}`}>Choose another venue</Link>
            : <PressButton className="mt-md" busy={loading} onClick={list.again}>Try again</PressButton>}
      </div>
    );
  }
  const editing = open?.kind === "prices" || open?.kind === "replace";
  const change = open && open.kind !== "prices" ? open : null;
  return (
    <div className="grid gap-lg">
      <div ref={top} tabIndex={-1} className="focus-ring">
        {page ? <p className="text-control text-ink-soft break-words">{page.businessName}, {page.venueName}</p> : null}
        {notice ? <p role={notice.alert ? "alert" : "status"} className={`mt-xs text-control ${notice.alert ? "text-risk-ink" : ""}`}>{notice.text}</p> : null}
        {problem ? <p role="alert" className="mt-xs text-control text-risk-ink">This list may be out of date. {problem.message}</p> : null}
        {problem && page ? <PressButton size="sm" className="mt-xs" busy={loading} onClick={list.again}>Check again</PressButton> : null}
        {open?.kind === "prices" && !confirmed ? <p role="status" className="mt-xs text-control">{loading ? "Checking your access again." : "The prices are hidden until your access is checked."} What you typed is kept.</p> : null}
      </div>
      {pending && !open ? <UnclearNotice pending={pending} tried={tried} onAgain={again} /> : null}
      {open?.kind === "prices" ? <div hidden={!confirmed} inert={!confirmed}><PriceEditor key={open.id} sheet={open.sheet} prices={list.formPrices} old={list.formOld} onClose={close} onUnclear={becameUnclear} onRefused={refused} onSaved={(answer, later) => priced(answer.replayed, later)} /></div> : null}
      {change?.kind === "replace" ? <ReplaceForm key={change.id} onLost={list.lost} asked={change.asked} row={change.row} onClose={close} onRefused={refused} onUnclear={becameUnclear} onDone={(answer) => changed(answer, change)} /> : null}
      {change?.kind === "remove" ? <RemoveDialog key={change.id} asked={change.asked} row={change.row} onClose={close} onRefused={refused} onUnclear={becameUnclear} onDone={(answer) => changed(answer)} /> : null}
      {change?.kind === "put_back" ? <PutBackDialog key={change.id} asked={change.asked} row={change.row} onClose={close} onRefused={refused} onUnclear={becameUnclear} onDone={(answer) => changed(answer)} /> : null}

      {editing || !page ? null : <>
        {canEdit && page.prices.currency === null ? <div className={CARD}><p className="text-control">Choose this venue&apos;s currency before you add prices.</p>
          <Link href={`/pilot/setup/venue?${new URLSearchParams(venue)}`} className="mt-xs inline-flex min-h-11 items-center text-control underline focus-ring">Open venue settings</Link></div> : null}
        <div className="grid gap-sm">
          <label className="block text-control">Search the list<input type="search" className={INPUT} maxLength={LIST_SEARCH_LIMIT} value={list.typed} placeholder="Producer, wine, vintage or size" onChange={(event) => list.setTyped(event.target.value)} /></label>
          {canEdit ? (
            <div className="flex flex-wrap gap-sm" role="group" aria-label="Which wines">
              <PressButton size="sm" aria-pressed={view === "listed"} tone={view === "listed" ? "primary" : "secondary"} onClick={() => list.setView("listed")}>On the list</PressButton>
              <PressButton size="sm" aria-pressed={view === "removed"} tone={view === "removed" ? "primary" : "secondary"} onClick={() => { setSelected(new Map()); list.setView("removed"); }}>Removed</PressButton>
            </div>
          ) : null}
          <p role="status" className="text-control text-ink-soft">{loading ? "Looking…" : `${page.list.total} ${page.list.total === 1 ? "wine" : "wines"}`}</p>
          <div className="flex flex-wrap gap-sm">
            {canEdit && selected.size > 0 && page.prices.currency && page.list.view === "listed" ? <PressButton tone="primary" disabled={pending !== null || !confirmed} onClick={() => void openPrices([...selected.values()])}>Set prices for {selected.size} {selected.size === 1 ? "wine" : "wines"}</PressButton> : null}
            {page.canSeeMargin && page.list.view === "listed" && page.list.wines.length > 0 && !list.margins ? <PressButton busy={loading} disabled={!confirmed} onClick={list.showMargins}>Show margins</PressButton> : null}
          </div>
          {list.margins ? <p className="text-caption text-ink-soft">Margin is the list price less the latest recorded cost. It is not what you earned on sales. {COST_TAX_WORDS}</p> : null}
        </div>
        {page.list.wines.length === 0 ? <Empty venue={venue} list={page.list} searched={list.searched} />
          : <WineRows page={page} money={confirmed ? "shown" : loading ? "checking" : "hidden"} margins={list.margins} held={pending !== null} selected={new Set(selected.keys())} onSelect={select} onAction={act} />}
        {page.list.nextCursor ? <div><PressButton busy={loading} onClick={list.more}>Show more wines</PressButton></div> : null}
      </>}
    </div>
  );
}

function Empty({ venue, list, searched }: { venue: VenueChoice; list: ListPage["list"]; searched: boolean }) {
  if (searched) return <p className="text-control">No wine matches that search. Try fewer words.</p>;
  if (list.view === "removed") return <p className="text-control">No wine was removed from this list.</p>;
  return <div className={CARD}><p className="text-control">There are no wines on this list yet.</p>{list.canEdit ? <Link href={`/pilot/setup?${new URLSearchParams(venue)}`} className={`mt-md ${PRIMARY_LINK}`}>Add wines</Link> : null}</div>;
}
