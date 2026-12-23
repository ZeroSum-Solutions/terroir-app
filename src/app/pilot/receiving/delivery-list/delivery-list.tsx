"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { confirmDeliveryRow, editDeliveryRow, type DeliveryPatch, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { readDeliveryList } from "@/domains/pilot/receiving/delivery-import";
import { receivingScopeSchema } from "@/domains/pilot/receiving/review-draft";
import { isLedgerText } from "@/domains/pilot/receiving/text-rules";
import type { LookupCandidateView, PilotScopeView } from "../receiving-api";
import { useAnswerGuard } from "../../setup/setup-api";
import { INPUT } from "../receiving-styles";
import { factsOf, namedColumns, slotFor } from "../missing-wine/details";
import { MissingWine } from "../missing-wine/missing-wine";
import { useOwnership } from "../missing-wine/use-ownership";
import type { useDeliveryReview } from "../use-delivery-review";
import { asOrdered, isChosenTwice, isReady as isFilled, rowsWord, winesWord } from "./list-words";
import { ListRow } from "./list-row";
import { loadWineReceipts, winesOf } from "./past-receipts";
import { repeatWarnings, type RepeatWarning } from "./repeat-invoice";
import { SaveCheck } from "./save-check";
import { isChecked, isWaiting, type SaveResult } from "./save-run";
import { StuckRow } from "./stuck-row";
import { useSuggestions } from "./use-suggestions";

export type ListSave = { scope: PilotScopeView; progress: { running: boolean; result: SaveResult | null } | null; /** `goOn` is asked after a waiting row is settled and before the others are sent. */ save: (ids: readonly string[], goOn?: () => Promise<boolean>) => Promise<void>;
  /** Opens a row that can’t be saved as it is, without sending anything. */ reopen: (id: string) => boolean; /** Forgets how the last save went. */ reset: () => void;
  /** A cost is open or was sent with a receipt. Only the single-receipt form can finish that one. */ costOpen: boolean };
type Check = { ids: string[]; stamp: string; warnings: RepeatWarning[]; history: "ready" | "unavailable"; again: number; resumed?: boolean };
/** What the person agreed to save together: each row exactly as it was checked, and the warnings they saw. */
type Batch = { rows: ReadonlyMap<string, string>; seen: ReadonlySet<string> };

const isSubstitution = (row: DeliveryRow) => row.disposition === "substitution";
const asChecked = (row: DeliveryRow) => `${row.revision}:${row.operationKey}`;
const stampOf = (rows: DeliveryRow[]) => rows.map((row) => `${row.id}:${row.revision}:${row.status}`).join();

/** Every warning in words that change when it does, so a new one is noticed. */
const warned = (warnings: RepeatWarning[]) => warnings.flatMap(({ rowId, earlier, alsoRows }) => [...earlier.map((item) => `${rowId}:${item.receivedAt}:${item.packageCount}`), ...alsoRows.map((row) => `${rowId}:row ${row}`)]);

/** What a list says that receiving could not use: rows it can't read, and columns such as a price. */
export function ListProblems({ text, loaded }: { text: string; loaded: readonly DeliveryRow[] }) {
  const { problems, unread } = useMemo(() => readDeliveryList(text), [text]);
  const missing = problems.filter((problem) => !loaded.some((row) => row.sourceRow === problem.sourceRow));
  return <>
    {missing.length ? <section aria-label="Rows that could not be read" className="mt-md rounded-card border border-rule-strong p-md">
      <p className="text-control font-medium text-risk-ink">{missing.length === 1 ? "1 row could not be read, so it is not in the list below." : `${missing.length} rows could not be read, so they are not in the list below.`}</p>
      <ul className="mt-xs space-y-sm">{missing.map((problem) => <li key={problem.sourceRow} className="text-body-sm"><p className="break-words text-ink">Row {problem.sourceRow}: {problem.text}</p><p className="break-words text-ink-soft">{problem.reason}</p></li>)}</ul>
      <p className="mt-sm text-body-sm text-ink-soft">Fix them in the supplier’s list and load them as a new list, or receive each one by itself.</p>
    </section> : null}
    {unread.length ? <p className="mt-sm break-words text-body-sm text-ink-soft">Not read from this list: {unread.join(", ")}. To keep a cost, save that wine by itself with its Match button.</p> : null}
  </>;
}

/** The whole delivery on one screen: suggested wines, one invoice number, what differs, one look, then save. */
export function DeliveryList({ delivery, list, locked }: { delivery: ReturnType<typeof useDeliveryReview>; list: ListSave; locked: boolean }) {
  const { scope, progress, save, costOpen } = list;
  const rows = useMemo(() => delivery.draft?.rows ?? [], [delivery.draft]);
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const [invoice, setInvoice] = useState(""), [note, setNote] = useState("");
  const [check, setCheck] = useState<Check | null>(null), [looking, setLooking] = useState(false);
  const [batch, setBatch] = useState<Batch>({ rows: new Map(), seen: new Set() });
  const token = useRef(0), outcome = useRef<HTMLParagraphElement>(null);
  useEffect(() => () => { ++token.current; }, []);

  const running = progress?.running === true, result = progress?.result ?? null;
  useEffect(() => { if (result) outcome.current?.focus(); }, [result]);
  const open = rows.filter((row) => row.status === "review"), waiting = rows.find(isWaiting) ?? null;
  const suggestions = useSuggestions(scope, delivery);
  /** Rows in doubt whose count the person looked at again here, each with the revision they saw. A later change needs another look. */
  const [recounted, setRecounted] = useState<ReadonlyMap<string, number>>(new Map());
  const isCounted = (row: DeliveryRow) => recounted.get(row.id) === row.revision || isChecked(row);
  const isReady = (row: DeliveryRow) => isFilled(row) && (delivery.doubt(row) === null || isCounted(row)) && !isChosenTwice(row, suggestions.of(row));
  const named = useMemo(() => namedColumns(delivery.draft), [delivery.draft]);
  const isMissing = (row: DeliveryRow) => row.status === "review" && row.candidate === null && suggestions.state === "ready";
  const ownership = useOwnership(scope, rows.some(isMissing));
  const addedTo = useRef<number | null>(null), guard = useAnswerGuard();
  useEffect(() => {
    if (addedTo.current === null) return;
    // The form that had the focus is gone; the person goes on from the wine it chose.
    document.querySelector<HTMLElement>(`[data-delivery-row="${addedTo.current}"] [data-row-wine]`)?.focus(); addedTo.current = null;
  }, [rows]);
  const still = locked || delivery.blocked || costOpen || waiting !== null || looking;
  const ticked = open.filter((row) => ticks.has(row.id)), ready = ticked.filter(isReady), unready = ticked.filter((row) => !isReady(row));
  // Only what the person already agreed to save together, exactly as they saw it, and only while the list's own last save is what stopped.
  // A save in the entry form ends that agreement, and after a reload nobody knows which rows it covered: they are checked again.
  const agreed = (row: DeliveryRow) => batch.rows.get(row.id) === asChecked(row);
  const rest = waiting && result?.stopped?.sourceRow === waiting.sourceRow && batch.rows.has(waiting.id) ? open.filter((row) => agreed(row) && isChecked(row) && isReady(row)) : [];
  // Any row that changes, here or in the entry form, can turn another one into a repeat.
  const checking = check && check.stamp === stampOf(rows) && rows.every((row) => !check.ids.includes(row.id) || isReady(row)) ? check : null;
  const stuck = result?.stopped?.stuck && waiting && waiting.sourceRow === result.stopped.sourceRow ? waiting : null;
  const latest = useRef({ delivery, save, rows, blocked: false });
  useEffect(() => { latest.current = { delivery, save, rows, blocked: locked || delivery.blocked || costOpen || waiting !== null }; });
  const numbers = new Set(open.map((row) => row.sourceRef.trim()));

  function change(ids: string[], patch: (row: DeliveryRow) => DeliveryPatch): boolean {
    setCheck(null); setNote("");
    if (delivery.changeRows(ids, (row) => editDeliveryRow(row, patch(row)))) return true;
    setNote("This browser couldn’t keep that change."); return false;
  }
  function tick(ids: string[], on: boolean) {
    setCheck(null);
    setTicks((shown) => { const next = new Set(shown); for (const id of ids) if (on) next.add(id); else next.delete(id); return next; });
  }
  function arrived() {
    const fits = ticked.filter(asOrdered), left = ticked.filter((row) => !asOrdered(row)).map((row) => row.sourceRow);
    if (!change(fits.map((row) => row.id), (row) => ({ arrived: row.planned, accepted: row.planned, excluded: "0" }))) return;
    setNote(`${winesWord(fits.length)} marked as arrived in full.${left.length ? ` ${rowsWord(left)} left as ${left.length === 1 ? "it was: its ordered number is" : "they were: the ordered number is"} missing, or something already differs.` : ""}`);
  }
  function useInvoice() {
    const reference = invoice.trim();
    if (!isLedgerText(reference, 400)) { setNote("Enter the invoice or delivery note number first."); return; }
    if (change(open.map((row) => row.id), () => ({ sourceRef: reference }))) setNote(`${reference} is now the number on ${winesWord(open.length)}.`);
  }
  /** Chooses a wine an owner just added, for the row it was added for and only while that row still waits for the same one. */
  function chooseAdded(id: string, substituted: boolean, candidate: LookupCandidateView): string | null {
    const row = delivery.keptRows().find((item) => item.id === id);
    if (row?.status !== "review" || row.candidate || isSubstitution(row) !== substituted) return "This row changed in the meantime, so it was left as it is.";
    if (!change([id], () => ({ candidate, operationKey: crypto.randomUUID() }))) return "This browser couldn’t keep that choice.";
    addedTo.current = row.sourceRow; setNote(`${candidate.producerName} ${candidate.wineName} is on the wine list now and chosen for row ${row.sourceRow}. Nothing is in stock yet.`);
    return null;
  }
  /** Every past receipt of the wines in these rows, or null when they can’t all be read. */
  async function loadPast(of: readonly DeliveryRow[]) {
    const partition = receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId });
    return loadWineReceipts(partition, winesOf(of));
  }
  /** Reads past receipts and says what they mean for these rows, or null when a row changed in the meantime. */
  async function inspect(ids: string[], again: number): Promise<Check | null> {
    const mine = ++token.current, stamp = stampOf(rows); setNote(""); setLooking(true);
    const history = await loadPast(rows.filter((row) => ids.includes(row.id)));
    if (mine !== token.current) return null;
    setLooking(false);
    if (stamp !== stampOf(latest.current.delivery.keptRows())) { setCheck(null); setNote("A row changed in the meantime, so nothing was sent. Check the wines again."); return null; }
    return { ids, stamp, warnings: repeatWarnings(rows.filter((row) => ids.includes(row.id)), rows, history), history: history ? "ready" : "unavailable", again };
  }
  async function look() { const found = await inspect(ready.map((row) => row.id), 0); if (found) setCheck(found); }
  /** The waiting row goes again at once, because the ledger knows its key. The others may have come in some other way since they were checked. */
  function resend(row: DeliveryRow) {
    const ids = rest.map((item) => item.id), { seen } = batch;
    setCheck(null); setNote("");
    if (!ids.length) { setBatch({ rows: new Map([[row.id, asChecked(row)]]), seen: new Set() }); void save([row.id]); return; }
    void save([row.id, ...ids], async () => {
      const kept = () => delivery.keptRows().filter((item) => ids.includes(item.id));
      const mine = ++token.current, asked = kept(), past = await loadPast(asked);
      if (mine !== token.current) return false;
      // A wine chosen while the read ran was not asked about, so nothing is known of it.
      const now = delivery.keptRows(), sending = kept(), known = new Set(winesOf(asked)), history = winesOf(sending).every((wine) => known.has(wine)) ? past : null;
      const warnings = repeatWarnings(sending, now, history);
      if (history && warned(warnings).every((warning) => seen.has(warning))) return true;
      setCheck({ ids, stamp: stampOf(now), warnings, history: history ? "ready" : "unavailable", again: 0, resumed: true }); return false;
    });
  }
  async function saveChecked() {
    if (!checking) return;
    const { ids, warnings, history, again } = checking, found = await inspect(ids, again + 1), seen = new Set(warned(warnings));
    if (!found) return;
    if (warned(found.warnings).some((warning) => !seen.has(warning)) || found.history === "unavailable" && history === "ready") { setCheck(found); return; }
    if (latest.current.blocked) { setCheck(null); setNote("Something else is being saved, so nothing was sent. Check the wines again."); return; }
    if (!latest.current.delivery.changeRows(ids, confirmDeliveryRow)) { setNote("This browser couldn’t keep your check, so nothing was sent."); return; }
    setTicks(new Set()); setCheck(null); setNote("");
    setBatch({ rows: new Map(rows.filter((row) => ids.includes(row.id)).map((row) => [row.id, asChecked(row)])), seen: new Set(warned(found.warnings)) });
    void latest.current.save(ids);
  }
  function reopen(row: DeliveryRow) { if (list.reopen(row.id)) { setNote(`Row ${row.sourceRow} is open for changes. Nothing was sent.`); } }

  const settled = rows.filter((row) => batch.rows.has(row.id) && row.status !== "review" && !isWaiting(row)).length;
  const summary = result ? [result.saved ? `${winesWord(result.saved)} saved to stock.` : "", result.none ? `${winesWord(result.none)} marked as none accepted.` : ""].filter(Boolean).join(" ") : "";
  return <div className="mt-md space-y-md">
    {running ? <p role="status" className="text-control">Saving one wine at a time: {settled} of {batch.rows.size} done. Keep this page open.</p> : null}
    {result ? <p ref={outcome} tabIndex={-1} role={result.stopped || result.refused.length ? "alert" : "status"} data-delivery-outcome className={`break-words text-control focus-ring ${result.stopped || result.refused.length ? "text-risk-ink" : "text-ink"}`}>
      {summary}{result.refused.map((refusal) => ` Row ${refusal.sourceRow} was not saved: ${refusal.message}`).join("")}{result.refused.length ? ` Nothing was added to stock for ${result.refused.length === 1 ? "it" : "them"}, and you can change ${result.refused.length === 1 ? "it" : "them"} below.` : ""}{result.stopped ? ` Stopped at row ${result.stopped.sourceRow}: ${result.stopped.message} Nothing after it was sent.` : ""}
    </p> : null}
    {costOpen && !running ? <p role="status" className="text-control text-ink-soft">{waiting ? `Row ${waiting.sourceRow} was sent with a cost. Send it again` : "A receipt with a cost is open. Save it or discard its cost"} in the receipt form above, then come back to this list.</p> : null}
    {stuck && !running && !costOpen ? <StuckRow key={stuck.id} row={stuck} locked={locked || delivery.blocked} load={() => loadPast([stuck])} onOpen={() => reopen(stuck)} /> : null}
    {waiting && !stuck && !running && !costOpen ? <PressButton tone="primary" size="lg" disabled={locked || delivery.blocked} onClick={() => resend(waiting)}>
      Send row {waiting.sourceRow} again{rest.length ? `, then save the other ${rest.length}` : ""}</PressButton> : null}
    {open.length && !running ? <>
      {suggestions.state === "unavailable" ? <div role="alert" className="text-body-sm text-risk-ink">Suggestions can’t load right now. You can still match each row by hand. <PressButton className="mt-xs" disabled={still} onClick={suggestions.retry}>Try suggestions again</PressButton></div> : null}
      <div>
        <label className="block text-control font-medium">Invoice number for the whole list<input className={INPUT} name="list-invoice" maxLength={400} disabled={still} value={invoice} onChange={(event) => setInvoice(event.target.value)} /></label>
        <p className="mt-xs text-body-sm text-grey">Entering the stock you already have? Type a name for it, such as Opening stock.{numbers.size > 1 ? ` The list has ${numbers.size} different numbers now; this replaces them all.` : ""}</p>
        <PressButton className="mt-sm" disabled={still || !invoice.trim()} onClick={useInvoice}>Use for every row</PressButton>
      </div>
      <div className="flex flex-wrap items-center gap-sm">
        <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" className="focus-ring h-5 w-5" checked={ticked.length === open.length} disabled={still} onChange={(event) => tick(open.map((row) => row.id), event.target.checked)} />Select every row</label>
        <PressButton disabled={still || ticked.length === 0} onClick={arrived}>All arrived as ordered</PressButton>
      </div>
      <p role="status" className="text-body-sm text-ink-soft">{note || `${ticked.length} of ${open.length} selected.`}</p>
    </> : null}
    <div className="grid gap-sm">{rows.map((row) => <ListRow key={row.id} row={row} match={suggestions.of(row)} looking={suggestions.state === "loading"} ticked={ticks.has(row.id)} locked={still} inForm={delivery.draft?.activeRowId === row.id}
      doubt={delivery.doubt(row)} counted={isChecked(row) ? "form" : isCounted(row)} onCounted={(on) => setRecounted((shown) => { const next = new Map(shown); if (on) next.set(row.id, row.revision); else next.delete(row.id); return next; })}
      onTick={(on) => tick([row.id], on)} onChange={(patch) => change([row.id], () => patch)} onSearch={() => { setCheck(null); delivery.select(row.id); }}
      onChoose={(candidate) => change([row.id], () => ({ candidate, operationKey: crypto.randomUUID() }))}
      missing={isMissing(row) ? <MissingWine key={String(isSubstitution(row))} scope={scope} ownership={ownership} facts={factsOf(row, named, Boolean(suggestions.of(row)?.suggestions.length))} locked={still} slot={slotFor(scope.venueId, row.id, isSubstitution(row))}
        guard={guard} onLeft={setNote} onAdded={(candidate) => chooseAdded(row.id, isSubstitution(row), candidate)} onLookAgain={suggestions.retry} /> : null} />)}</div>
    {open.length && !running && !waiting ? checking
      ? <SaveCheck key={checking.again} reason={checking.again > 0 ? "changed" : checking.resumed ? "resumed" : null} rows={rows.filter((row) => checking.ids.includes(row.id))} venueName={scope.venueName} warnings={checking.warnings} history={checking.history} locked={still} onSave={() => void saveChecked()} onBack={() => setCheck(null)} />
      : <div className="space-y-sm">
        {unready.length ? <p className="text-body-sm text-ink-soft">{rowsWord(unready.map((row) => row.sourceRow))} of your selection {unready.length === 1 ? "is" : "are"} not ready. The steps left are shown on {unready.length === 1 ? "that row" : "those rows"}.</p> : null}
        <PressButton tone="primary" size="lg" busy={looking} disabled={still || ready.length === 0} onClick={() => void look()}>{looking ? "Checking past receipts…" : ready.length ? `Check ${winesWord(ready.length)} before saving` : "Select the wines to save"}</PressButton>
      </div> : null}
  </div>;
}
