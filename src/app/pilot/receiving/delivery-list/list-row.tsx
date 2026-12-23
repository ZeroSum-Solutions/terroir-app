"use client";
import { useId, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { deliveryIssues, dispositionSchema, type DeliveryPatch, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { caseWord, packNotation } from "@/domains/pilot/receiving/delivery-import";
import { INPUT } from "../receiving-styles";
import { LISTED_TWICE, type LookupCandidateView } from "../receiving-api";
import type { RowMatchView } from "./match-api";
import { countWords, differsWords, hasDifference, isChosenTwice, wineWords } from "./list-words";
import { isWaiting } from "./save-run";

type Props = {
  row: DeliveryRow; match: RowMatchView | null; looking: boolean; ticked: boolean; locked: boolean; inForm: boolean;
  onTick: (ticked: boolean) => void; onChange: (patch: DeliveryPatch) => void; onChoose: (candidate: LookupCandidateView) => void; onSearch: () => void;
  /** Why this row’s number may be wrong, and whether the person counted again: here, or by checking the row in the entry form. */ doubt: string | null; counted: boolean | "form"; onCounted: (counted: boolean) => void;
  /** What to do when the wine is not on the wine list. */ missing?: ReactNode;
};
const FIELDS = [["planned", "Ordered"], ["arrived", "Arrived"], ["accepted", "Accepted into stock"], ["excluded", "Turned away"]] as const;

function finished(row: DeliveryRow): string | null {
  // A receipt kept by an older version of this list never had its number stored.
  if ((row.receipt || row.legacyReceiptId) && row.accepted === "") return "Saved to stock · quantity unknown.";
  if (row.receipt || row.legacyReceiptId) return `Saved to stock: ${countWords(row)}${row.candidate ? ` of ${wineWords(row.candidate)}` : ""}.`;
  if (row.status === "zero") return "None accepted. Nothing was added to stock.";
  return isWaiting(row) ? "Not confirmed as saved yet. Send this receipt again." : null;
}

function Suggestions({ row, match, looking, locked, inForm, onChoose, onSearch, missing }: Omit<Props, "ticked" | "onTick" | "onChange" | "doubt" | "counted" | "onCounted">) {
  const others = (match?.suggestions ?? []).filter(({ candidate }) => candidate.packageId !== row.candidate?.packageId || candidate.approvalId !== row.candidate?.approvalId);
  const chosen = match?.suggestions.find(({ candidate }) => candidate.packageId === row.candidate?.packageId);
  const [changing, setChanging] = useState(false);
  const twice = isChosenTwice(row, match), warning = chosen ? differsWords(chosen.differs) : null;
  return <div className="mt-sm space-y-sm">
    {row.candidate ? <p tabIndex={-1} data-row-wine className="break-words text-control focus-ring">Goes in as <span className="font-medium">{wineWords(row.candidate)}</span></p>
      : <p className="text-body-sm text-grey">{looking ? "Looking for this wine…" : row.disposition === "substitution" ? "Choose the wine that came instead." : others.length ? "Which wine is it?" : "No suggestion for this row. Match it by hand."}</p>}
    {twice ? <p className="text-body-sm text-risk-ink">{LISTED_TWICE}</p> : null}
    {warning ? <p className="text-body-sm text-risk-ink">{warning}</p> : null}
    {row.candidate && others.length && !changing ? <PressButton className="mr-sm" aria-expanded={false} disabled={locked} onClick={() => setChanging(true)}>Other suggestions for row {row.sourceRow}</PressButton> : null}
    {!row.candidate || changing ? others.length ? <ul aria-label={`Suggested wines for row ${row.sourceRow}`} className="grid gap-sm">{others.map(({ candidate, differs, confirmable }) => <li key={`${candidate.approvalId}:${candidate.packageId}`} className="min-w-0 rounded-card border border-rule bg-surface p-sm">
      <p className="break-words text-control">{wineWords(candidate)}</p>
      {differs.length ? <p className="mt-2xs text-body-sm text-risk-ink">{differsWords(differs)}</p> : null}
      {confirmable ? <PressButton className="mt-xs" aria-label={`Use ${wineWords(candidate)} for row ${row.sourceRow}`} disabled={locked} onClick={() => { setChanging(false); onChoose(candidate); }}>Use this wine</PressButton>
        : <p className="mt-2xs text-body-sm text-grey">This wine is in the catalog twice, so it can’t be chosen. Ask an owner to merge the two.</p>}
    </li>)}</ul> : null : null}
    <PressButton aria-pressed={inForm} disabled={locked} onClick={onSearch}>Match row {row.sourceRow} to a wine</PressButton>
    {missing}
  </div>;
}

/** One line of the delivery: tick it, check its wine, and say what differs. */
export function ListRow(props: Props) {
  const { row, ticked, locked, onTick, onChange, doubt, counted, onCounted } = props;
  const [open, setOpen] = useState(false), panel = useId();
  const done = finished(row), issues = done ? [] : [...deliveryIssues(row), ...(doubt && !counted ? ["Check the count of this row."] : []), ...(isChosenTwice(row, props.match) ? ["Choose a wine that the catalog lists once."] : [])], pack = done ? null : packNotation(row.sourceProduct) ?? caseWord(row.sourceProduct), name = row.sourceProduct || row.product;
  return <article className="rounded-card border border-rule p-md" data-delivery-row={row.sourceRow}>
    {done ? <h4 className="break-words text-control">Row {row.sourceRow}: {name}</h4>
      : <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" className="focus-ring h-5 w-5 shrink-0" checked={ticked} disabled={locked} onChange={(event) => onTick(event.target.checked)} />
        <span className="min-w-0 break-words font-medium">Row {row.sourceRow}: {name}</span></label>}
    <p className="mt-xs break-words text-control">Ordered {row.planned || "unknown"} · arrived {row.arrived || "unknown"} · accepted {row.accepted || "unknown"} · turned away {row.excluded || "unknown"} · {row.sourceRef || "no invoice number"}</p>
    {row.disposition !== "none" || row.note ? <p className="mt-xs break-words text-body-sm text-ink-soft">What differs: {row.note || "no reason given yet"}</p> : null}
    {pack ? <p className="mt-xs text-body-sm text-ink-soft">The list says “{pack}”. Count single bottles, not cases.</p> : null}
    {done ? <p className="mt-xs text-control">{done}</p> : <>
      {doubt ? <div className="mt-sm"><p className="break-words text-body-sm text-risk-ink">{doubt}</p>
        {counted === "form" ? <p className="mt-xs text-control">You checked the numbers of row {row.sourceRow}.</p>
          : <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" className="focus-ring h-5 w-5 shrink-0" checked={counted} disabled={locked} onChange={(event) => onCounted(event.target.checked)} />The numbers of row {row.sourceRow} count single bottles</label>}</div> : null}
      <Suggestions {...props} />
      <PressButton className="mt-sm" aria-expanded={open} aria-controls={panel} disabled={locked} onClick={() => setOpen(!open)}>{open ? "Close the numbers" : hasDifference(row) ? `Change what differs in row ${row.sourceRow}` : `Something differs in row ${row.sourceRow}`}</PressButton>
      {open ? <fieldset id={panel} disabled={locked} className="mt-sm grid gap-sm sm:grid-cols-2">
        <legend className="sr-only">Numbers of row {row.sourceRow}</legend>
        {FIELDS.map(([field, label]) => <label className="block text-control" key={field}>{label}<input className={INPUT} type="text" inputMode="numeric" maxLength={10} name={field} value={row[field]} onChange={(event) => onChange({ [field]: event.target.value })} /></label>)}
        <label className="block text-control">If anything differs<SelectField className={INPUT} name="disposition" value={row.disposition} onChange={(event) => onChange({ disposition: dispositionSchema.parse(event.target.value) })}>
          <option value="none">Nothing differs</option><option value="delivery_difference">Different from the order</option><option value="excluded">Turned away</option><option value="damage">Damaged</option><option value="substitution">Substituted · choose the wine that came</option>
        </SelectField></label>
        <label className="block text-control">Why it differs<input className={INPUT} name="note" maxLength={400} value={row.note} onChange={(event) => onChange({ note: event.target.value })} /></label>
        <label className="block text-control sm:col-span-2">Invoice or delivery note number<input className={INPUT} name="sourceRef" maxLength={400} value={row.sourceRef} onChange={(event) => onChange({ sourceRef: event.target.value })} /></label>
      </fieldset> : null}
      {ticked && issues.length ? <div className="mt-sm text-body-sm text-ink-soft"><p className="font-medium">Still to do in row {row.sourceRow}</p><ul className="mt-2xs space-y-2xs">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul></div> : null}
    </>}
  </article>;
}
