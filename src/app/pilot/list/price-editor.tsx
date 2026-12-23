"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { LIST_REFUSALS, wineWords } from "@/domains/pilot/list/contract";
import { PRICE_SAVE_LIMIT, type PriceSeries, type SavedPrices } from "@/domains/pilot/pricing/contract";
import type { PriceCurrency } from "@/domains/pilot/pricing/money";
import { CARD, INPUT, useAnswerGuard, useLeaveGuard } from "../setup/setup-api";
import { accessLost, readOwnerPrices, type Asked } from "./list-api";
import { sendKept, takeEnd, type Kept } from "./pending";
import { GlassSize, PriceBox } from "./price-box";
import { fieldFor, fieldsFor, leftTheList, rebase, reviewPrices, startProblem, startsAfterPlan, type PriceField, type PricedWine } from "./price-form";
import { useMinuteRead } from "./use-minute-read";

/** What the editor was opened with. It stays as it was while the editor is open, whatever the page behind it reads. */
export type PriceSheet = { asked: Asked; wines: PricedWine[]; prices: PriceSeries[]; offers?: PriceSeries[]; currency: PriceCurrency; timeZone: string | null };
type Props = {
  sheet: PriceSheet; onSaved: (answer: SavedPrices, later: boolean) => void; onClose: () => void; onUnclear: () => void;
  onRefused: (refusal: { status: number; code: string; message: string }) => void;
};
/** The page behind the editor is no longer what was reviewed, so the editor closes and the list is read again. */
const LEAVES = new Set(["LIST_CHANGED", "LIST_CURRENCY_CHANGED", "LIST_CURRENCY_NOT_SET", "LIST_TIME_ZONE_CHANGED", "LIST_TIME_ZONE_NOT_SET"]);

/** Type, review before and after, then save. The save names every price that was read when the form opened, so one that moved is refused. */
export function PriceEditor({ sheet, onSaved, onClose, onUnclear, onRefused }: Props) {
  const { asked, wines, prices, offers = [], currency, timeZone } = sheet;
  const [fields, setFields] = useState(() => fieldsFor(wines, prices, offers));
  const [later, setLater] = useState(false);
  const [startsAt, setStartsAt] = useState("");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [old, setOld] = useState(false);
  /** Grows with every save, so a read that started before it changes nothing after it. */
  const saves = useRef(0);
  const answerGuard = useAnswerGuard();
  const review = reviewPrices(fields, { currency, timeZone, startsAt: later ? startsAt : null });
  useLeaveGuard(busy || review.lines.length > 0 || review.problems.size > 0);
  useEffect(() => { heading.current?.focus(); }, [step]);

  const update = (key: string, change: Partial<PriceField>) => setFields((all) => all.map((field) => field.key === key ? { ...field, ...change } : field));

  function toReview() {
    setChecked(true);
    setMessage(null);
    const start = later && timeZone ? startProblem(startsAt, timeZone) : null;
    if (review.problems.size > 0) return setMessage("Correct the marked prices first.");
    if (start) return setMessage(start);
    if (timeZone && startsAfterPlan(fields, review.lines, timeZone)) return setMessage(LIST_REFUSALS.LIST_PLAN_WAITING.message);
    if (review.lines.length === 0) return setMessage("Nothing is different yet.");
    if (review.lines.length > PRICE_SAVE_LIMIT) return setMessage(`Save up to ${PRICE_SAVE_LIMIT} prices at a time.`);
    setStep("review");
  }

  /** The prices read now take the place of those the form was opened with. False when the form had to close. */
  function follow(now: PriceSeries[]): boolean {
    if (leftTheList(fields, now)) { onRefused({ status: 409, code: "LIST_CHANGED", message: LIST_REFUSALS.LIST_CHANGED.message }); return false; }
    setFields((all) => rebase(all, now));
    setOld(false);
    return true;
  }
  useMinuteRead(!busy, async () => {
    const current = answerGuard(), before = saves.current;
    const now = await readOwnerPrices(asked, wines.map((wine) => wine.packageId));
    if (!current() || saves.current !== before) return;
    if (!now.ok) return accessLost(now) ? onRefused(now) : setOld(true);
    if (!follow(now.data) || rebase(fields, now.data).every((field, index) => field === fields[index])) return;
    setMessage("A price changed while this was open. Check the marked prices before you save.");
    setStep("edit");
  });

  async function save() {
    saves.current += 1;
    const planned = review.lines.some((line) => line.startsAt !== null);
    const named = wines.filter((wine) => review.packageIds.includes(wine.packageId)).map(wineWords);
    const kept: Kept = {
      kind: "prices", packageIds: review.packageIds,
      request: { requestKey: crypto.randomUUID(), accountId: asked.accountId, businessId: asked.businessId, venueId: asked.venueId, currency, timeZone, lines: review.lines },
      words: `${planned ? `Prices from ${startsAt.replace("T", " ")}` : "Prices"} for ${named.slice(0, 3).join("; ")}${named.length > 3 ? ` and ${named.length - 3} more` : ""}.`,
    };
    const current = answerGuard();
    setBusy(true);
    setMessage(null);
    const outcome = await sendKept(kept, { again: false });
    if (!current()) return;
    takeEnd(kept.request.requestKey);
    if (outcome.state === "priced") return onSaved(outcome.answer, planned);
    if (outcome.state !== "refused") return onUnclear();
    if (outcome.status === 403 || LEAVES.has(outcome.code)) return onRefused(outcome);
    if (outcome.code === "LIST_PRICE_STALE") {
      const now = await readOwnerPrices(asked, wines.map((wine) => wine.packageId));
      if (!current()) return;
      if (!now.ok && accessLost(now)) return onRefused(now);
      if (now.ok && !follow(now.data)) return;
      if (!now.ok) setOld(true);
      setMessage(now.ok ? outcome.message : `${outcome.message} The current price couldn't be read; close this and open it again.`);
      setStep("edit");
    } else setMessage(outcome.message);
    setBusy(false);
  }

  return (
    <section className={CARD} aria-labelledby={titleId}>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">{step === "edit" ? "Set prices" : "Check before you save"}</h2>
      {step === "edit" ? (
        <div className="mt-sm grid gap-lg">
          <p className="text-control text-ink-soft">Prices are in {currency}. Leave a box empty if you don&apos;t sell the wine that way.</p>
          {offers.length > 0 ? <p className="text-control">These boxes hold the prices of the wine you replaced. Check them. They are saved only when you say so.</p> : null}
          {wines.map((wine) => (
            <fieldset key={wine.packageId} className="grid gap-md border-t border-rule pt-md">
              <legend className="text-control font-semibold break-words">{wineWords(wine)}</legend>
              {fields.filter((field) => field.packageId === wine.packageId).map((field) => (
                <PriceBox key={field.key} field={field} old={old} timeZone={timeZone} problem={checked ? review.problems.get(field.key) : undefined} onChange={(change) => update(field.key, change)} />
              ))}
              <GlassSize wine={wine} fields={fields} onAdd={(pourMl) => setFields((all) => [...all, fieldFor(wine, { serving: "glass", pourMl })])} />
            </fieldset>
          ))}
          {timeZone ? (
            <div className="grid gap-sm">
              <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" className="size-5 focus-ring" checked={later} onChange={(event) => setLater(event.target.checked)} />Start later</label>
              {later ? <>
                <label className="block text-control">Starts at<span className="block text-caption text-ink-soft">Venue time ({timeZone})</span>
                  <input type="datetime-local" className={INPUT} value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></label>
                <p className="text-caption text-ink-soft">Each price can have one planned change. A new one that starts earlier, or at the same time, takes its place.</p>
              </> : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="mt-sm grid gap-md">
          <p className="text-control text-ink-soft">{review.lines.some((line) => line.startsAt !== null) ? `From ${startsAt.replace("T", " ")}, venue time (${timeZone}).` : "From now."} Earlier prices stay in the history.</p>
          {wines.filter((wine) => review.packageIds.includes(wine.packageId)).map((wine) => (
            <div key={wine.packageId} className="border-t border-rule pt-sm">
              <p className="text-control font-semibold break-words">{wineWords(wine)}</p>
              <ul className="mt-xs grid gap-sm">
                {review.changes.filter((change) => change.packageId === wine.packageId).map((change) => (
                  <li key={change.key} className="text-control break-words">{change.label}<span className="block text-ink-soft">{old ? "When last read" : "Now"}: {change.before}</span><span className="block font-semibold">New: {change.after}</span>
                    {change.planned ? <span className="block">{change.planned}</span> : null}</li>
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
