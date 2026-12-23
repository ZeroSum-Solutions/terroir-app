"use client";
import { useId, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { PosWorkspace } from "@/domains/pilot/pos/contract";
import { CONFIRM_WORD_INPUT, confirmWord } from "@/lib/pilot/confirm-word";
import { LOCAL_INPUT_MAX, localTimeProblem, readInstant, readLocalInput, repeatedHour, shownLocalInput } from "@/lib/pilot/local-datetime";
import { readableTime } from "../service/service-words";
import { checkSale, DEFAULT_SOURCE, DEFAULT_VERSION, DIFFERENT_SALE, FUTURE_TIME, MOVED_TIME, SALE_KIND_WORDS, saleTimeError, savedVersions, SKIPPED_TIME, type SaleDraft, type SaleErrors, type SaleField } from "./pos-sale-fields";

export const POS_INPUT = "mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
type Props = {
  draft: SaleDraft; packages: PosWorkspace["packages"]; names: ReadonlyMap<string, string>; observations: PosWorkspace["observations"]; locked: boolean; reviewed: boolean; word: string;
  /** The chosen wine's list price, to look at only: it is not part of the record. */
  price?: ReactNode;
  onChange: (patch: Partial<SaleDraft>) => void; onReviewed: (value: boolean) => void; onWord: (value: string) => void; onSave: () => void;
};

export function PosSaleForm({ draft, packages, names, observations, locked, reviewed, word, price, onChange, onReviewed, onWord, onSave }: Props) {
  const id = useId();
  const form = useRef<HTMLDivElement>(null), more = useRef<HTMLDetailsElement>(null);
  const [found, setErrors] = useState<SaleErrors>({});
  // Said at once: the field is empty then, and nothing else would explain why.
  const errors: SaleErrors = localTimeProblem(draft.occurredAt) === "moved" ? { ...found, occurredAt: MOVED_TIME } : found;
  // The two defaults show until someone edits them, so an emptied field stays empty while typing.
  const [edited, setEdited] = useState<{ sourceRevision?: true; sourceRef?: true }>({});

  function change(field: SaleField, value: string) {
    onChange({ [field]: field === "packageId" ? value || null : value });
    setErrors(current => ({ ...current, [field]: undefined }));
  }
  function changeTime(value: string) {
    onChange({ occurredAt: value });
    const problem = value ? saleTimeError(value, Date.now()) : undefined;
    // A half-typed year is left alone; these two can't be finished by typing more.
    setErrors(current => ({ ...current, clocks: undefined, occurredAt: problem === FUTURE_TIME || problem === SKIPPED_TIME ? problem : undefined }));
  }
  function save() {
    const { errors: problems, first } = checkSale(draft, packages.map(p => p.packageId), Date.now());
    setErrors(problems);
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

  const already = savedVersions(observations, draft.sourceEventId);
  const version = draft.sourceRevision.trim() || DEFAULT_VERSION, source = draft.sourceRef.trim() || DEFAULT_SOURCE;
  // "More details" may be closed, or a field in it emptied, so anything but the two values it starts with is said by the tick.
  const unusual = version !== DEFAULT_VERSION || source !== DEFAULT_SOURCE || (!!edited.sourceRevision || !!draft.sourceRevision) && !draft.sourceRevision.trim() || (!!edited.sourceRef || !!draft.sourceRef) && !draft.sourceRef.trim();
  const hour = repeatedHour(draft.occurredAt);
  const side = !hour || localTimeProblem(draft.occurredAt) ? "" : readInstant(draft.occurredAt) === readInstant(hour.after) ? "after" : "before";

  return <div ref={form} className="space-y-sm">
    {row("packageId", "Wine and bottle size", <SelectField aria-label="Wine and bottle size" {...shared("packageId")} value={draft.packageId ?? ""} onChange={e => change("packageId", e.target.value)}>
      <option value="">Choose a wine</option>
      {packages.map(p => <option key={p.packageId} value={p.packageId}>{p.label}</option>)}
    </SelectField>)}
    {price}
    {text("sourceEventId", "Till record number", 200, draft.sourceEventId)}
    <div aria-live="polite">{already.length > 0 && <div className="space-y-xs text-control">
      <p>This till record is already saved:</p>
      <ul className="list-disc pl-md">{already.map(o => <li key={o.id} className="break-words">{names.get(o.packageId) ?? "A wine no longer on the list"} · {SALE_KIND_WORDS[o.financialStatus]} · {o.quantityMl} ml · {readableTime(o.occurredAt)} · version {o.sourceRevision}</li>)}</ul>
      <p>Don’t enter the same sale again. For a later void, refund or correction, open More details and give a new version. {DIFFERENT_SALE}</p>
    </div>}</div>
    {row("occurredAt", "When it happened", <input aria-label="When it happened" {...shared("occurredAt")} type="datetime-local" max={LOCAL_INPUT_MAX} value={shownLocalInput(draft.occurredAt)} onChange={e => changeTime(readLocalInput(e.target.value, draft.occurredAt))} />)}
    {hour && row("clocks", "Before or after the clocks went back?", <SelectField aria-label="Before or after the clocks went back?" {...shared("clocks")} value={side} onChange={e => changeTime(e.target.value === "after" ? hour.after : hour.before)}>
      {!side && <option value="">This time happened twice. Choose one</option>}
      <option value="before">Before, the first time</option>
      <option value="after">After, the second time</option>
    </SelectField>)}
    {text("quantityMl", "ml sold", 5, draft.quantityMl)}
    <label className="block text-control">Type of record
      <SelectField aria-label="Type of record" className={POS_INPUT} value={draft.financialStatus} disabled={locked} onChange={e => onChange({ financialStatus: e.target.value as SaleDraft["financialStatus"] })}>
        {Object.entries(SALE_KIND_WORDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
    </label>
    <details ref={more}>
      <summary className="flex min-h-11 cursor-pointer items-center rounded-[14px] text-control focus-ring">More details</summary>
      <div className="space-y-sm">
        <p className="text-control text-grey">Most sales need no change here. Give a new version only for a later void, refund or correction of a till record that is already saved. Never use one to enter the same sale again. {DIFFERENT_SALE}</p>
        {text("sourceRevision", "Till record version", 100, edited.sourceRevision ? draft.sourceRevision : draft.sourceRevision || DEFAULT_VERSION, () => setEdited(current => ({ ...current, sourceRevision: true })))}
        {text("sourceRef", "Where it came from", 200, edited.sourceRef ? draft.sourceRef : draft.sourceRef || DEFAULT_SOURCE, () => setEdited(current => ({ ...current, sourceRef: true })))}
      </div>
    </details>
    <div aria-live="polite">{unusual && <p className="break-words text-control">This saves as version {version}, from: {source}.</p>}</div>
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
