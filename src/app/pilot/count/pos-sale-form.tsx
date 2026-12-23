"use client";
import { useId, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { PosWorkspace } from "@/domains/pilot/pos/contract";
import { CONFIRM_WORD_INPUT, confirmWord } from "@/lib/pilot/confirm-word";
import { fromLocalInput, toLocalInput } from "@/lib/pilot/local-datetime";
import { checkSale, DEFAULT_SOURCE, DEFAULT_VERSION, FUTURE_TIME, SALE_KIND_WORDS, saleTimeError, type SaleDraft, type SaleErrors, type SaleField } from "./pos-sale-fields";

export const POS_INPUT = "mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
type Props = {
  draft: SaleDraft; packages: PosWorkspace["packages"]; locked: boolean; reviewed: boolean; word: string;
  onChange: (patch: Partial<SaleDraft>) => void; onReviewed: (value: boolean) => void; onWord: (value: string) => void; onSave: () => void;
};

export function PosSaleForm({ draft, packages, locked, reviewed, word, onChange, onReviewed, onWord, onSave }: Props) {
  const id = useId();
  const form = useRef<HTMLDivElement>(null), more = useRef<HTMLDetailsElement>(null);
  const [errors, setErrors] = useState<SaleErrors>({});
  // The two defaults show until someone edits them, so an emptied field stays empty while typing.
  const [edited, setEdited] = useState<{ sourceRevision?: true; sourceRef?: true }>({});

  function change(field: SaleField, value: string) {
    onChange({ [field]: field === "packageId" ? value || null : value });
    setErrors(current => ({ ...current, [field]: field === "occurredAt" && value && saleTimeError(value, Date.now()) === FUTURE_TIME ? FUTURE_TIME : undefined }));
  }
  function save() {
    const { errors: found, first } = checkSale(draft, packages.map(p => p.packageId), Date.now());
    setErrors(found);
    if (!first) { onSave(); return; }
    // A closed section cannot take focus.
    if ((first === "sourceRevision" || first === "sourceRef") && more.current) more.current.open = true;
    form.current?.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus();
  }
  const shared = (field: SaleField) => ({
    "data-field": field, className: POS_INPUT, disabled: locked,
    "aria-invalid": errors[field] ? true : undefined, "aria-describedby": errors[field] ? `${id}-${field}` : undefined,
  });
  // The message sits outside the label, so it describes the field instead of renaming it.
  const row = (field: SaleField, label: string, control: ReactNode) => <div>
    <label className="block text-control">{label}{control}</label>
    <div aria-live="polite">{errors[field] && <p id={`${id}-${field}`} className="mt-xs text-control text-risk-ink">{errors[field]}</p>}</div>
  </div>;
  const text = (field: "sourceEventId" | "quantityMl" | "sourceRevision" | "sourceRef", label: string, max: number, value: string, onEdit?: () => void) => row(field, label,
    <input aria-label={label} {...shared(field)} type="text" inputMode={field === "quantityMl" ? "numeric" : undefined} maxLength={max} value={value} onChange={e => { onEdit?.(); change(field, e.target.value); }} />);

  return <div ref={form} className="space-y-sm">
    {row("packageId", "Wine and bottle size", <SelectField aria-label="Wine and bottle size" {...shared("packageId")} value={draft.packageId ?? ""} onChange={e => change("packageId", e.target.value)}>
      <option value="">Choose a wine</option>
      {packages.map(p => <option key={p.packageId} value={p.packageId}>{p.label}</option>)}
    </SelectField>)}
    {text("sourceEventId", "Till record number", 200, draft.sourceEventId)}
    {row("occurredAt", "When it happened", <input aria-label="When it happened" {...shared("occurredAt")} type="datetime-local" value={toLocalInput(draft.occurredAt)} onChange={e => change("occurredAt", fromLocalInput(e.target.value))} />)}
    {text("quantityMl", "ml sold", 5, draft.quantityMl)}
    <label className="block text-control">Type of record
      <SelectField aria-label="Type of record" className={POS_INPUT} value={draft.financialStatus} disabled={locked} onChange={e => onChange({ financialStatus: e.target.value as SaleDraft["financialStatus"] })}>
        {Object.entries(SALE_KIND_WORDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
    </label>
    <details ref={more}>
      <summary className="flex min-h-11 cursor-pointer items-center rounded-[14px] text-control focus-ring">More details</summary>
      <div className="space-y-sm">
        <p className="text-control text-grey">Most sales need no change here. Give a new version when you enter the same till record again, like a void after its sale.</p>
        {text("sourceRevision", "Till record version", 100, edited.sourceRevision ? draft.sourceRevision : draft.sourceRevision || DEFAULT_VERSION, () => setEdited(current => ({ ...current, sourceRevision: true })))}
        {text("sourceRef", "Where it came from", 200, edited.sourceRef ? draft.sourceRef : draft.sourceRef || DEFAULT_SOURCE, () => setEdited(current => ({ ...current, sourceRef: true })))}
      </div>
    </details>
    <label className="flex min-h-11 items-start gap-sm text-control">
      <input type="checkbox" className="mt-xs size-5 shrink-0" checked={reviewed} disabled={locked} onChange={e => onReviewed(e.target.checked)} />
      <span>I checked the till record, its type and the ml. This doesn’t change stock.</span>
    </label>
    <label className="block text-control">Type RECORD to confirm
      <input aria-label="Type RECORD to confirm" {...CONFIRM_WORD_INPUT} className={POS_INPUT} maxLength={6} value={word} disabled={locked} onChange={e => onWord(confirmWord(e.target.value))} />
    </label>
    <PressButton disabled={locked || !reviewed || word !== "RECORD"} onClick={save}>Save sales record</PressButton>
  </div>;
}
