"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { wineDetails, wineWords, type ListPage, type ListRow } from "@/domains/pilot/list/contract";
import type { MarginRow } from "@/domains/pilot/pricing/contract";
import { MARGIN_UNAVAILABLE_WORDS, marginLine } from "@/domains/pilot/pricing/margin";
import { formatMinor, priceCurrencySchema } from "@/domains/pilot/pricing/money";
import { packageWords } from "@/domains/pilot/pricing/package-words";
import { inServingOrder, NO_PRICE, pricesInEffect, priceWithTax, servingWords, venueTime } from "@/domains/pilot/pricing/words";

export type RowAction = "prices" | "replace" | "remove" | "put_back";
type Props = {
  page: ListPage; margins: MarginRow[] | null;
  /** No price is shown, and none can be set, until the access of the person looking is checked. */
  money: "shown" | "checking" | "hidden";
  /** True while an earlier change has no clear answer: nothing else can be changed. */
  held: boolean; selected: ReadonlySet<string>;
  onSelect: (row: ListRow, on: boolean) => void; onAction: (action: RowAction, row: ListRow) => void;
};

export function WineRows({ page, margins, money, held, selected, onSelect, onAction }: Props) {
  const { list, prices } = page;
  return (
    <ul className="grid gap-md">
      {list.wines.map((row) => (
        <li key={row.approvalId} className="rounded-card border border-rule bg-surface p-md">
          <div className="flex items-start gap-sm">
            {list.canEdit && list.view === "listed" ? (
              <label className="flex size-11 shrink-0 items-center justify-center"><span className="sr-only">Choose {wineWords(row)}</span>
                <input type="checkbox" className="size-5 focus-ring" checked={selected.has(row.packageId)} onChange={(event) => onSelect(row, event.target.checked)} />
              </label>
            ) : null}
            <div className="min-w-0 grow">
              <h3 className="text-control font-semibold break-words">{row.producer} {row.wine}</h3>
              <p className="text-control text-ink-soft">{wineDetails(row)}</p>
              {list.view === "removed" ? <p className="text-control">{row.removedAt ? `Removed ${venueTime(row.removedAt, prices.timeZone, { dateOnly: true })}` : "Not on the list yet"}{row.replacedBy ? `. Replaced by ${wineWords(row.replacedBy)}` : ""}</p>
                : money !== "shown" ? <p className="mt-xs text-control text-ink-soft">{money === "checking" ? "Checking the price…" : "The price is hidden until your access is checked."}</p>
                : <Prices page={page} row={row} margins={margins} />}
              {row.replaces ? <p className="mt-xs text-caption text-ink-soft break-words">Replaced {wineWords(row.replaces)}</p> : null}
            </div>
          </div>
          {list.canEdit ? (
            <div className="mt-sm flex flex-wrap gap-sm">
              {list.view === "listed" ? <>
                <PressButton size="sm" disabled={held || money !== "shown" || prices.currency === null} aria-label={`Set prices for ${wineWords(row)}`} onClick={() => onAction("prices", row)}>Set prices</PressButton>
                {row.packageKind === "bottle" ? <PressButton size="sm" disabled={held} aria-label={`Correct ${wineWords(row)}`} onClick={() => onAction("replace", row)}>Correct</PressButton> : null}
                <PressButton size="sm" disabled={held} aria-label={`Remove ${wineWords(row)}`} onClick={() => onAction("remove", row)}>Remove</PressButton>
              </> : <PressButton size="sm" disabled={held} aria-label={`Put back ${wineWords(row)}`} onClick={() => onAction("put_back", row)}>Put back</PressButton>}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Prices({ page: { prices }, row, margins }: { page: ListPage; row: ListRow; margins: MarginRow[] | null }) {
  const now = pricesInEffect(prices.prices, row.packageId, row.packageKind);
  // A margin belongs to one price: beside any other price it would be wrong.
  const shown = new Set(now.map((item) => item.priceId));
  const planned = prices.prices.filter((item) => item.packageId === row.packageId && item.next);
  return (
    <>
      {now.length === 0 ? <p className="mt-xs text-control">{NO_PRICE}</p> : (
        <ul className="mt-xs grid gap-xs">{now.map((item) => <li key={item.serving} className="text-control tabular-nums">{item.serving}: <strong>{item.price}</strong> <span className="text-ink-soft">{item.tax}</span></li>)}</ul>
      )}
      {planned.map((item) => <p key={servingWords(item)} className="mt-xs text-caption text-ink-soft">Planned: {servingWords(item, row.packageKind)} {priceWithTax(item.next)} from {venueTime(item.next!.from, prices.timeZone)}</p>)}
      {margins ? inServingOrder(margins.filter((item) => item.packageId === row.packageId && shown.has(item.priceId))).map((item) => <MarginNote key={servingWords(item)} item={item} packageKind={row.packageKind} timeZone={prices.timeZone} />) : null}
    </>
  );
}

function MarginNote({ item, packageKind, timeZone }: { item: MarginRow; packageKind: string; timeZone: string | null }) {
  const costCurrency = item.cost ? priceCurrencySchema.safeParse(item.cost.currency) : null;
  const date = (value: string) => venueTime(value, timeZone, { dateOnly: true });
  return (
    <p className="mt-xs text-caption text-ink-soft tabular-nums">
      {servingWords(item, packageKind)} margin on list price: {item.margin.state === "known"
        ? <strong className={item.margin.profitMinor.startsWith("-") ? "text-risk-ink" : "text-ink"}>{marginLine(item.margin, item.currency)}</strong>
        : MARGIN_UNAVAILABLE_WORDS[item.margin.reason]}.
      {item.margin.state === "known" ? ` The wine costs ${item.margin.costPercent} of the price.` : ""} Price from {date(item.priceFrom)}.
      {item.cost && costCurrency?.success ? ` Latest recorded cost ${formatMinor(item.cost.amountMinor, costCurrency.data)} per ${packageWords(packageKind).toLowerCase()}, delivered ${date(item.cost.receivedAt)}.` : ""}
    </p>
  );
}
