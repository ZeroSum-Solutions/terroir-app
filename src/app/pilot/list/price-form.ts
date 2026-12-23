import { LIST_REFUSALS, type ListedWine } from "@/domains/pilot/list/contract";
import { POUR_ML, type PriceLine, type PriceSeries, type PriceVersion, type TaxBasis } from "@/domains/pilot/pricing/contract";
import { minorDigits, parsePrice, priceProblemWords, type PriceCurrency } from "@/domains/pilot/pricing/money";
import { venueInstants } from "@/domains/pilot/pricing/venue-instant";
import { inServingOrder, NOT_SOLD, priceWithTax, servingWords, TAX_WORDS, venueTime } from "@/domains/pilot/pricing/words";

export type PricedWine = ListedWine & { approvalId: string };
type Serving = Pick<PriceSeries, "serving" | "pourMl">;

/** One price box: what was read, and what is typed over it. */
export type PriceField = Serving & {
  key: string; approvalId: string; packageId: string; packageKind: string;
  current: PriceVersion | null; next: PriceVersion | null; newestPriceId: string | null;
  typed: string; cancelPlanned: boolean;
  /** This price's own tax setting. Empty until a person says it for a price that has none. */
  taxBasis: TaxBasis | "";
  /** The price this one had on the wine it replaced: offered, never saved by itself. */
  offered: boolean;
  /** What happened to the price while this form was open. */
  moved: "no" | "saved" | "started";
};

const typedFor = (price: PriceVersion | null) =>
  price && price.amountMinor !== null && price.currency !== null ? minorDigits(BigInt(price.amountMinor), price.currency) : "";
const keyOf = (packageId: string, serving: Serving) => `${packageId}|${serving.serving}|${serving.pourMl ?? ""}`;
const inEffect = (series: PriceSeries | undefined) => !!series?.current && series.current.amountMinor !== null;

export function fieldFor(wine: PricedWine, serving: Serving, series?: PriceSeries, offer?: PriceSeries): PriceField {
  const offered = !inEffect(series) && inEffect(offer), shown = (offered ? offer!.current : series?.current) ?? null;
  return {
    key: keyOf(wine.packageId, serving), approvalId: wine.approvalId, packageId: wine.packageId, packageKind: wine.packageKind, serving: serving.serving, pourMl: serving.pourMl,
    current: series?.current ?? null, next: series?.next ?? null, newestPriceId: series?.newestPriceId ?? null,
    typed: typedFor(shown), taxBasis: shown?.taxBasis ?? "", cancelPlanned: false, offered, moved: "no",
  };
}

/** A bottle box for every bottle (another package has only glass prices), and one for each glass size it already has. `offers` are the prices of the wine it replaced. */
export function fieldsFor(wines: readonly PricedWine[], prices: readonly PriceSeries[], offers: readonly PriceSeries[] = []): PriceField[] {
  return wines.flatMap((wine) => {
    const own = prices.filter((item) => item.packageId === wine.packageId);
    const usable = offers.filter((item) => inEffect(item) && (item.pourMl ?? 0) <= wine.volumeMl);
    const whole = wine.packageKind === "bottle" || own.some((item) => item.pourMl === null);
    const servings = new Map<string, Serving>(whole ? [["", { serving: "bottle", pourMl: null }]] : []);
    for (const item of [...own, ...usable]) if (item.pourMl !== null) servings.set(String(item.pourMl), { serving: "glass", pourMl: item.pourMl });
    return inServingOrder([...servings.values()]).map((serving) => fieldFor(wine, serving,
      own.find((item) => item.pourMl === serving.pourMl), usable.find((item) => item.pourMl === serving.pourMl)));
  });
}

export function pourProblem(text: string, wine: PricedWine, fields: readonly PriceField[]): { pourMl: number } | { problem: string } {
  const match = /^([0-9]{1,5})\s*(?:ml)?$/i.exec(text.trim());
  const pourMl = match ? Number(match[1]) : 0;
  if (pourMl < POUR_ML.min || pourMl > POUR_ML.max) return { problem: `Give the glass size in ml, from ${POUR_ML.min} to ${POUR_ML.max}.` };
  if (pourMl > wine.volumeMl) return { problem: "A glass can't be larger than the bottle." };
  return fields.some((field) => field.packageId === wine.packageId && field.pourMl === pourMl) ? { problem: "That glass size is already here." } : { pourMl };
}

/** Why a later start can't be used, in words, or null when it can. */
export function startProblem(startsAt: string, timeZone: string): string | null {
  if (startsAt === "") return "Choose when the new prices start.";
  const moments = venueInstants(startsAt, timeZone);
  if (moments === null || moments.length === 0) return LIST_REFUSALS.LIST_START_INVALID.message;
  return moments.length > 1 ? LIST_REFUSALS.LIST_START_REPEATED.message : null;
}

/** Whether a line would start after a change already planned for the same price. The save refuses that, so it is said before the review. */
export function startsAfterPlan(fields: readonly PriceField[], lines: readonly PriceLine[], timeZone: string): boolean {
  return lines.some((line) => {
    const next = fields.find((field) => field.approvalId === line.approvalId && field.pourMl === line.pourMl)?.next;
    const start = next && line.startsAt !== null ? venueInstants(line.startsAt, timeZone)?.[0] : undefined;
    return next && start ? start.getTime() > Date.parse(next.from) : false;
  });
}

/** `planned` says by name what happens to the change planned earlier, when there is one. */
export type PriceChange = { key: string; packageId: string; label: string; before: string; after: string; planned: string | null };
export type PriceReview = { problems: Map<string, string>; lines: PriceLine[]; packageIds: string[]; changes: PriceChange[] };

function plannedWords(field: PriceField, startsAt: string | null, timeZone: string | null): string | null {
  if (!field.next) return null;
  const named = `The change planned for ${venueTime(field.next.from, timeZone)}, ${priceWithTax(field.next)}, is ${startsAt === null ? "cancelled" : "replaced by this one"}.`;
  return field.newestPriceId === field.next.priceId ? named : `${named} So is every other change planned for this price.`;
}

/**
 * Only what differs from what was read becomes a line, with both price ids that were read. An empty box means "not
 * sold this way", never zero. A price has one planned change at most: a new one takes its place. Cancelling one
 * without a new price saves today's price from now, whatever start was chosen for the others.
 */
export function reviewPrices(fields: readonly PriceField[], options: { currency: PriceCurrency; startsAt: string | null; timeZone: string | null }): PriceReview {
  const review: PriceReview = { problems: new Map(), lines: [], packageIds: [], changes: [] };
  for (const field of fields) {
    const parsed = parsePrice(field.typed, options.currency);
    if (parsed.kind === "problem") { review.problems.set(field.key, priceProblemWords(parsed.problem, options.currency)); continue; }
    const amountMinor = parsed.kind === "price" ? parsed.amountMinor : null;
    const same = amountMinor === (field.current?.amountMinor ?? null) && (amountMinor === null || field.taxBasis === field.current?.taxBasis);
    if (same && !field.cancelPlanned) continue;
    if (amountMinor !== null && field.taxBasis === "") { review.problems.set(field.key, "Say whether this price includes tax."); continue; }
    if (amountMinor !== null && field.serving === "bottle" && field.packageKind !== "bottle") { review.problems.set(field.key, "Only a bottle can have a bottle price. Leave this empty."); continue; }
    const taxBasis = amountMinor === null || field.taxBasis === "" ? null : field.taxBasis;
    const startsAt = same ? null : options.startsAt;
    review.lines.push({ approvalId: field.approvalId, serving: field.serving, pourMl: field.pourMl, expectedPriceId: field.newestPriceId,
      expectedCurrentPriceId: field.current?.priceId ?? null, amountMinor, taxBasis, startsAt });
    review.packageIds.push(field.packageId);
    review.changes.push({
      key: field.key, packageId: field.packageId, label: servingWords(field, field.packageKind), before: priceWithTax(field.current),
      after: amountMinor === null || taxBasis === null ? NOT_SOLD : `${options.currency} ${minorDigits(BigInt(amountMinor), options.currency)} ${TAX_WORDS[taxBasis]}`,
      planned: plannedWords(field, startsAt, options.timeZone),
    });
  }
  return review;
}

/** A wine that had a price and has no series in a new answer is not on the list any more: a price is never deleted. */
export const leftTheList = (fields: readonly PriceField[], prices: readonly PriceSeries[]): boolean =>
  fields.some((field) => field.newestPriceId !== null && !prices.some((item) => item.packageId === field.packageId));

/**
 * After a refusal or a new read: the prices read now replace what was read before. Boxes nobody touched follow them; touched ones
 * stay and are marked, so the person sees the current price next to their own before saving again. A planned price
 * that has started changes the current one without a new save, so all three ids are compared.
 */
export function rebase(fields: readonly PriceField[], prices: readonly PriceSeries[]): PriceField[] {
  return fields.map((field) => {
    const now = prices.find((item) => item.packageId === field.packageId && item.pourMl === field.pourMl);
    const newestPriceId = now?.newestPriceId ?? null, current = now?.current ?? null, next = now?.next ?? null;
    if (newestPriceId === field.newestPriceId && current?.priceId === field.current?.priceId && next?.priceId === field.next?.priceId) return field;
    const untouched = !field.offered && field.typed === typedFor(field.current) && field.taxBasis === (field.current?.taxBasis ?? "");
    return { ...field, current, next, newestPriceId, cancelPlanned: false, moved: newestPriceId === field.newestPriceId ? "started" : "saved",
      ...(untouched ? { typed: typedFor(current), taxBasis: current?.taxBasis ?? "" } : {}) };
  });
}
