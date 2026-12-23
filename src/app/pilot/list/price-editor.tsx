"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { wineWords } from "@/domains/pilot/list/contract";
import { PRICE_SAVE_LIMIT, setPricesResultSchema, type PriceSeries, type TaxBasis } from "@/domains/pilot/pricing/contract";
import type { PriceCurrency } from "@/domains/pilot/pricing/money";
import { priceWords, servingWords, venueTime } from "@/domains/pilot/pricing/words";
import { CARD, INPUT, requestKeyFor, sendSetup, settleRequestKey, useAnswerGuard, useLeaveGuard } from "../setup/setup-api";
import { outcomeUnknown, PRICES_URL, readPrices, UNKNOWN_WORDS, type VenueChoice } from "./list-api";
import { fieldFor, fieldsFor, pourProblem, rebase, reviewPrices, sharedTaxBasis, type PriceField, type PricedWine } from "./price-form";

type Props = {
  account: string; venue: VenueChoice; wines: PricedWine[]; prices: PriceSeries[]; offers?: PriceSeries[];
  currency: PriceCurrency; timeZone: string | null;
  onSaved: (message: string) => void; onClose: () => void; onListChanged: (message: string) => void;
};

/** Type, review before and after, then save. What was read when the form opened is what the save names, so a price that moved is refused. */
export function PriceEditor({ account, venue, wines, prices, offers = [], currency, timeZone, onSaved, onClose, onListChanged }: Props) {
  const [fields, setFields] = useState(() => fieldsFor(wines, prices, offers));
  const [taxBasis, setTaxBasis] = useState<TaxBasis | "">(() => sharedTaxBasis([...prices.filter((item) => wines.some((wine) => wine.packageId === item.packageId)), ...offers]));
  const [later, setLater] = useState(false);
  const [startsAt, setStartsAt] = useState("");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const taxId = useId();
  const answerGuard = useAnswerGuard();
  const review = reviewPrices(fields, { currency, taxBasis, startsAt: later ? startsAt : null });
  useLeaveGuard(busy || review.lines.length > 0 || review.problems.size > 0 || review.needsTax);
  useEffect(() => { heading.current?.focus(); }, [step]);

  const update = (key: string, change: Partial<PriceField>) => setFields((all) => all.map((field) => field.key === key ? { ...field, ...change } : field));

  function toReview() {
    setChecked(true);
    setMessage(null);
    if (review.problems.size > 0) return setMessage("Correct the marked prices first.");
    if (review.needsTax) return setMessage("Say whether these prices include tax.");
    if (later && startsAt === "") return setMessage("Choose when the new prices start.");
    if (review.lines.length === 0) return setMessage("Nothing is different yet.");
    if (review.lines.length > PRICE_SAVE_LIMIT) return setMessage(`Save up to ${PRICE_SAVE_LIMIT} prices at a time.`);
    setStep("review");
  }

  async function save() {
    const body = { ...venue, currency, lines: review.lines };
    const current = answerGuard();
    setBusy(true);
    setMessage(null);
    const sent = await sendSetup(PRICES_URL, setPricesResultSchema, { body: { requestKey: requestKeyFor(account, "list-prices", body), ...body } });
    if (!current()) return;
    settleRequestKey(account, "list-prices", sent);
    if (sent.ok) return onSaved(later ? "Saved. The new prices start at the time you chose." : "Prices saved.");
    if (sent.code === "LIST_CHANGED") return onListChanged(sent.message);
    if (sent.code === "LIST_PRICE_STALE") {
      const now = await readPrices(venue, wines.map((wine) => wine.packageId));
      if (!current()) return;
      if (now.ok) setFields((all) => rebase(all, now.data));
      setMessage(now.ok ? sent.message : `${sent.message} The current price couldn't be read; close this and open it again.`);
      setStep("edit");
    } else setMessage(outcomeUnknown(sent) ? UNKNOWN_WORDS : sent.message);
    setBusy(false);
  }

  return (
    <section className={CARD} aria-labelledby={`${taxId}-title`}>
      <h2 id={`${taxId}-title`} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">{step === "edit" ? "Set prices" : "Check before you save"}</h2>
      {step === "edit" ? (
        <div className="mt-sm grid gap-lg">
          <p className="text-control text-ink-soft">Prices are in {currency}. Leave a box empty if you don&apos;t sell the wine that way.</p>
          {offers.length > 0 ? <p className="text-control">These boxes hold the prices of the wine you replaced. Check them. They are saved only when you say so.</p> : null}
          {wines.map((wine) => (
            <fieldset key={wine.packageId} className="grid gap-md border-t border-rule pt-md">
              <legend className="text-control font-semibold break-words">{wineWords(wine)}</legend>
              {fields.filter((field) => field.packageId === wine.packageId).map((field) => (
                <PriceBox key={field.key} field={field} timeZone={timeZone} problem={checked ? review.problems.get(field.key) : undefined} onChange={(change) => update(field.key, change)} />
              ))}
              <GlassSize wine={wine} fields={fields} onAdd={(pourMl) => setFields((all) => [...all, fieldFor(wine, { serving: "glass", pourMl })])} />
            </fieldset>
          ))}
          <label className="block text-control" htmlFor={taxId}>Do these prices include tax?
            <SelectField id={taxId} className={INPUT} value={taxBasis} onChange={(event) => setTaxBasis(event.target.value as TaxBasis | "")}>
              <option value="">Choose</option><option value="includes_tax">Yes, tax is included</option><option value="before_tax">No, tax is added later</option>
            </SelectField>
          </label>
          {timeZone ? (
            <div className="grid gap-sm">
              <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" className="size-5 focus-ring" checked={later} onChange={(event) => setLater(event.target.checked)} />Start later</label>
              {later ? <label className="block text-control">Starts at<span className="block text-caption text-ink-soft">Venue time ({timeZone})</span>
                <input type="datetime-local" className={INPUT} value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></label> : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="mt-sm grid gap-md">
          <p className="text-control text-ink-soft">{later ? `From ${startsAt.replace("T", " ")}, venue time.` : "From now."} Earlier prices stay in the history.</p>
          {wines.filter((wine) => review.changes.some((change) => change.packageId === wine.packageId)).map((wine) => (
            <div key={wine.packageId} className="border-t border-rule pt-sm">
              <p className="text-control font-semibold break-words">{wineWords(wine)}</p>
              <ul className="mt-xs grid gap-sm">
                {review.changes.filter((change) => change.packageId === wine.packageId).map((change) => (
                  <li key={change.key} className="text-control break-words">{change.label}<span className="block text-ink-soft">Now: {change.before}</span><span className="block font-semibold">New: {change.after}</span></li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {message ? <p role="alert" className="mt-md text-control text-risk-ink">{message}</p> : null}
      <div className="mt-lg flex flex-wrap gap-sm">
        {step === "edit"
          ? <><PressButton tone="primary" onClick={toReview}>Review prices</PressButton><PressButton onClick={onClose}>Cancel</PressButton></>
          : <><PressButton tone="primary" busy={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save prices"}</PressButton><PressButton disabled={busy} onClick={() => { setMessage(null); setStep("edit"); }}>Back</PressButton></>}
      </div>
    </section>
  );
}

function PriceBox({ field, problem, timeZone, onChange }: { field: PriceField; problem?: string; timeZone: string | null; onChange: (change: Partial<PriceField>) => void }) {
  const note = useId();
  return (
    <div>
      <label className="block text-control">{servingWords(field)}
        <input className={INPUT} inputMode="decimal" autoComplete="off" maxLength={24} value={field.typed} aria-invalid={problem ? true : undefined} aria-describedby={note} onChange={(event) => onChange({ typed: event.target.value })} />
      </label>
      <p id={note} className={`mt-xs text-caption ${field.moved || problem ? "text-risk-ink" : "text-ink-soft"}`}>
        {problem ? `${problem} ` : ""}{field.moved ? "Changed by someone else. " : ""}Now: {priceWords(field.current)}{field.offered ? ". The box holds the old wine's price" : ""}
      </p>
      {field.next ? (
        <label className="mt-xs flex min-h-11 items-center gap-sm text-control">
          <input type="checkbox" className="size-5 focus-ring" checked={field.cancelPlanned} onChange={(event) => onChange({ cancelPlanned: event.target.checked })} />
          Cancel the planned change: {priceWords(field.next)} from {venueTime(field.next.from, timeZone)}
        </label>
      ) : null}
    </div>
  );
}

function GlassSize({ wine, fields, onAdd }: { wine: PricedWine; fields: PriceField[]; onAdd: (pourMl: number) => void }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  function add() {
    const size = pourProblem(text, wine, fields);
    if ("problem" in size) return setProblem(size.problem);
    onAdd(size.pourMl);
    setText("");
    setProblem(null);
  }
  return (
    <div>
      <div className="flex items-end gap-sm">
        <label className="block min-w-0 grow text-control">Another glass size, in ml<input className={INPUT} inputMode="numeric" maxLength={8} value={text} onChange={(event) => setText(event.target.value)} /></label>
        <PressButton size="lg" disabled={text.trim() === ""} onClick={add}>Add</PressButton>
      </div>
      {problem ? <p role="alert" className="mt-xs text-caption text-risk-ink">{problem}</p> : null}
    </div>
  );
}
