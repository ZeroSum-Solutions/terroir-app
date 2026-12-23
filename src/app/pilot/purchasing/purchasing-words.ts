import { MIN_HISTORY_DAYS, type CostMovement, type CostPoint, type PurchasingRow, type WindowDays } from "@/domains/analytics/market/history";
import { COST_CURRENCY_EXPONENTS } from "@/domains/pilot/receiving/cost";
import { plural, vintageWord } from "../service/service-words";
import { formatVenueTime, venueTimeInSentence } from "../today/venue-time";
import type { PurchasingGroup } from "./purchasing-order";
import { noneOnHand } from "./purchasing-order";

/**
 * Plain words for the figures the server sent. No figure is worked out, rounded
 * or converted here, and one that is not known says so and says why.
 */

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
export const mlWords = (ml: number) => `${number.format(ml)} ml`;
const dayWord = (days: number) => `${number.format(days)} ${days === 1 ? "day" : "days"}`;
const NO_TIME = "time not recorded";
/** For the middle of a sentence: "today, 6:42 PM". */
export const timeInSentence = (iso: string) => venueTimeInSentence(iso) ?? NO_TIME;

export const wineWords = (row: PurchasingRow) => `${row.producerName} ${row.wineName} ${vintageWord(row)} ${row.volumeMl} ml`;

export function onHandWords(row: PurchasingRow): string {
  if (row.onHand.state === "unknown") return "Not known";
  if (noneOnHand(row)) return "None";
  const { sealedPackages, openMl } = row.onHand;
  const sealed = `${number.format(sealedPackages)} sealed ${sealedPackages === 1 ? "bottle" : "bottles"}`;
  if (openMl === 0) return sealed;
  return sealedPackages === 0 ? `${mlWords(openMl)} open` : `${sealed}, ${mlWords(openMl)} open`;
}

/** The short answer to "how long will it last". */
export function lastsWords(row: PurchasingRow): string {
  const supply = row.daysOfSupply;
  if (row.usageMl > 0 && noneOnHand(row)) return "None left";
  switch (supply.state) {
    case "known": return supply.underOneTenth ? "Less than 0.1 days" : `About ${dayWord(supply.days)}`;
    case "no_usage": return "No pace to go by";
    case "not_enough_history": return "Not known yet";
    case "stock_unknown": return "Not known";
  }
}

/** Said under a days-left figure whose pace comes from less than the chosen period. */
export function lastsNote(row: PurchasingRow, days: WindowDays): string | null {
  const over = row.averageDaily?.overDays;
  if (over === undefined || over >= days || row.daysOfSupply.state !== "known" || noneOnHand(row)) return null;
  return `Based on ${dayWord(over)}, not ${days}`;
}

/** Why there is no days-left figure, or null when there is one. */
export function whyNotKnown(row: PurchasingRow, days: WindowDays): string | null {
  const stock = row.onHand.state === "unknown"
    ? "Not every bottle of this wine could be accounted for, so its stock is not known. Refresh to try again. If it stays this way, check the wine in Service."
    : null;
  switch (row.daysOfSupply.state) {
    case "known": return null;
    case "stock_unknown": return `${stock ?? "The stock of this wine is not known."} Without it, days left can’t be worked out.`;
    case "not_enough_history":
      return [stock, `Days left needs at least ${MIN_HISTORY_DAYS} days of history at this venue.`].filter(Boolean).join(" ");
    case "no_usage": return `Nothing was poured from this wine in the last ${days} days, so there is no pace to work out days left from.`;
  }
}

export function groupWords(group: PurchasingGroup, days: WindowDays): { title: string; hint: string } {
  switch (group) {
    case "none_left": return { title: "None left", hint: `Poured in the last ${days} days, with nothing on hand now.` };
    case "lasting": return { title: "Running down", hint: "Shortest first, if pouring carries on at the same pace." };
    case "stock_unknown": return { title: "Stock not known", hint: "Not every bottle could be accounted for, so days left can’t be worked out." };
    case "not_enough_history": return { title: "Not enough history yet", hint: `Days left needs at least ${MIN_HISTORY_DAYS} days of history at this venue.` };
    case "no_usage": return { title: `Not poured in the last ${days} days`, hint: "There is no pace to work out days left from." };
  }
}

export type Fact = { label: string; value: string };

function averageWords(row: PurchasingRow, days: WindowDays): string {
  const average = row.averageDaily;
  if (!average) return `Not known yet. It needs at least ${MIN_HISTORY_DAYS} days of history at this venue.`;
  const amount = average.underOneTenth ? "Less than 0.1 ml" : mlWords(average.ml);
  // The server averages over one day at least, so a wine that came two hours ago has not been here that long.
  const reason = average.overDays >= days ? "" : average.overDays === 1 ? ", the shortest period used" : ", the time this wine has been here";
  return `${amount} a day over ${dayWord(average.overDays)}${reason}`;
}

function countWords(row: PurchasingRow): string {
  const entries = plural(row.evidence.countAdjustments, "count entry", "count entries");
  if (row.evidence.countAdjustments === 0) return "None";
  if (row.countAdjustmentMl === 0) return `No change overall, from ${entries}`;
  return row.countAdjustmentMl > 0 ? `${mlWords(row.countAdjustmentMl)} added by ${entries}`
    : `${mlWords(Math.abs(row.countAdjustmentMl))} taken off by ${entries}`;
}

/** What stands behind a row's figures. */
export function evidenceFacts(row: PurchasingRow, days: WindowDays): Fact[] {
  const { pours, wastes, undone, receipts } = row.evidence;
  return [
    { label: "Period", value: `${formatVenueTime(row.windowStart) ?? NO_TIME} to ${timeInSentence(row.windowEnd)}` },
    { label: "Poured", value: pours === 0 ? "Nothing" : `${mlWords(row.usageMl)} in ${plural(pours, "pour")}` },
    { label: "Average", value: averageWords(row, days) },
    { label: "Wasted", value: wastes === 0 ? "Nothing" : `${mlWords(row.wasteMl)} in ${plural(wastes, "entry", "entries")}` },
    { label: "Changed by counts", value: countWords(row) },
    ...(undone > 0 ? [{ label: "Undone", value: `${plural(undone, "entry", "entries")} taken back, not included above` }] : []),
    { label: "Deliveries", value: receipts === 0 || row.firstReceivedAt === null ? "None that still count. Each one was reversed."
      : `${number.format(receipts)} so far, the first ${timeInSentence(row.firstReceivedAt)}` },
  ];
}

const isKnownCurrency = (currency: string): currency is keyof typeof COST_CURRENCY_EXPONENTS => Object.hasOwn(COST_CURRENCY_EXPONENTS, currency);

/** Exact digits, never through a floating number. Without a known number of decimals the amount is not guessed. */
export function moneyWords(minor: string, currency: string): string {
  if (!isKnownCurrency(currency)) return `an amount in ${currency} that can’t be shown here`;
  const exponent = COST_CURRENCY_EXPONENTS[currency];
  const digits = minor.replace("-", "").padStart(exponent + 1, "0");
  return `${currency} ${exponent ? `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}` : digits}`;
}

const pointWords = (point: CostPoint) => `${moneyWords(point.amountMinor, point.currency)} per package, delivered ${timeInSentence(point.receivedAt)}`;

/** The row's one-line cost: the latest, and which way it moved. */
export function costSummary(cost: CostMovement): { latest: string; change: string | null } {
  if (cost.state === "no_cost") return { latest: "Not recorded", change: null };
  const latest = moneyWords(cost.latest.amountMinor, cost.latest.currency);
  return { latest: latest.charAt(0).toUpperCase() + latest.slice(1), change: cost.state === "compared" ? changeWords(cost)
    : cost.state === "currency_mismatch" ? "Different currency from the cost before" : null };
}

function changeWords(cost: Extract<CostMovement, { state: "compared" }>): string {
  if (cost.changeMinor === "0") return "Same as the last recorded cost before it";
  const direction = cost.changeMinor.startsWith("-") ? "Down" : "Up";
  const percent = cost.changePercent === null ? "" : cost.changePercent === "0.0" ? " (less than 0.1%)" : ` (${cost.changePercent.replace("-", "")}%)`;
  return `${direction} ${moneyWords(cost.changeMinor, cost.latest.currency)}${percent}`;
}

/** Cost in full, called only for a row that came with cost. */
export function costFacts(cost: CostMovement): Fact[] {
  switch (cost.state) {
    case "no_cost": return [{ label: "Cost", value: "No delivery of this wine has a cost recorded." }];
    case "no_comparison": return [{ label: "Latest cost", value: pointWords(cost.latest) },
      { label: "Change", value: "Nothing to compare with. Only one delivery has a cost." }];
    case "currency_mismatch": return [{ label: "Latest cost", value: pointWords(cost.latest) }, { label: "Cost before", value: pointWords(cost.previous) },
      { label: "Change", value: "Not compared, because the two costs are in different currencies." }];
    case "compared": return [{ label: "Latest cost", value: pointWords(cost.latest) }, { label: "Cost before", value: pointWords(cost.previous) },
      { label: "Change", value: cost.changePercent === null && cost.changeMinor !== "0"
        ? `${changeWords(cost)}. There is no percentage, because the cost before was zero.` : changeWords(cost) }];
  }
}
