import type { ListedWine } from "@/domains/pilot/list/contract";
import { POUR_ML, type PriceLine, type PriceSeries, type PriceVersion, type TaxBasis } from "@/domains/pilot/pricing/contract";
import { minorDigits, parsePrice, priceProblemWords, type PriceCurrency } from "@/domains/pilot/pricing/money";
import { inServingOrder, NOT_SOLD, priceWords, servingWords, TAX_WORDS } from "@/domains/pilot/pricing/words";

export type PricedWine = ListedWine & { approvalId: string };
type Serving = Pick<PriceSeries, "serving" | "pourMl">;

/** One price box: what was read, and what is typed over it. */
export type PriceField = Serving & {
  key: string; approvalId: string; packageId: string;
  current: PriceVersion | null; next: PriceVersion | null; newestPriceId: string | null;
  typed: string; cancelPlanned: boolean;
  /** The price this one had on the wine it replaced: offered, never saved by itself. */
  offered: boolean;
  /** The price moved while this form was open. */
  moved: boolean;
};

const typedFor = (price: PriceVersion | null) =>
  price && price.amountMinor !== null && price.currency !== null ? minorDigits(BigInt(price.amountMinor), price.currency) : "";
const keyOf = (packageId: string, serving: Serving) => `${packageId}|${serving.serving}|${serving.pourMl ?? ""}`;
const inEffect = (series: PriceSeries | undefined) => !!series?.current && series.current.amountMinor !== null;

export function fieldFor(wine: PricedWine, serving: Serving, series?: PriceSeries, offer?: PriceSeries): PriceField {
  const offered = !inEffect(series) && inEffect(offer);
  return {
    key: keyOf(wine.packageId, serving), approvalId: wine.approvalId, packageId: wine.packageId, serving: serving.serving, pourMl: serving.pourMl,
    current: series?.current ?? null, next: series?.next ?? null, newestPriceId: series?.newestPriceId ?? null,
    typed: typedFor(offered ? offer!.current : series?.current ?? null), cancelPlanned: false, offered, moved: false,
  };
}

/** A bottle box for every wine, and one for each glass size it already has. `offers` are the prices of the wine it replaced. */
export function fieldsFor(wines: readonly PricedWine[], prices: readonly PriceSeries[], offers: readonly PriceSeries[] = []): PriceField[] {
  return wines.flatMap((wine) => {
    const own = prices.filter((item) => item.packageId === wine.packageId);
    const usable = offers.filter((item) => inEffect(item) && (item.pourMl ?? 0) <= wine.volumeMl);
    const servings = new Map<string, Serving>([["", { serving: "bottle", pourMl: null }]]);
    for (const item of [...own, ...usable]) if (item.pourMl !== null) servings.set(String(item.pourMl), { serving: "glass", pourMl: item.pourMl });
    return inServingOrder([...servings.values()]).map((serving) => fieldFor(wine, serving,
      own.find((item) => item.pourMl === serving.pourMl), usable.find((item) => item.pourMl === serving.pourMl)));
  });
}

/** The tax basis all shown prices share, or "" when there is none to follow: then a person chooses. */
export function sharedTaxBasis(series: readonly PriceSeries[]): TaxBasis | "" {
  const found = new Set(series.filter(inEffect).map((item) => item.current!.taxBasis!));
  return found.size === 1 ? [...found][0] : "";
}

export function pourProblem(text: string, wine: PricedWine, fields: readonly PriceField[]): { pourMl: number } | { problem: string } {
  const match = /^([0-9]{1,5})\s*(?:ml)?$/i.exec(text.trim());
  const pourMl = match ? Number(match[1]) : 0;
  if (pourMl < POUR_ML.min || pourMl > POUR_ML.max) return { problem: `Give the glass size in ml, from ${POUR_ML.min} to ${POUR_ML.max}.` };
  if (pourMl > wine.volumeMl) return { problem: "A glass can't be larger than the bottle." };
  return fields.some((field) => field.packageId === wine.packageId && field.pourMl === pourMl) ? { problem: "That glass size is already here." } : { pourMl };
}

export type PriceChange = { key: string; packageId: string; label: string; before: string; after: string };
export type PriceReview = { problems: Map<string, string>; needsTax: boolean; lines: PriceLine[]; changes: PriceChange[] };

/** Only what differs from what was read becomes a line. An empty box means "not sold this way", never zero. */
export function reviewPrices(fields: readonly PriceField[], options: { currency: PriceCurrency; taxBasis: TaxBasis | ""; startsAt: string | null }): PriceReview {
  const review: PriceReview = { problems: new Map(), needsTax: false, lines: [], changes: [] };
  for (const field of fields) {
    const parsed = parsePrice(field.typed, options.currency);
    if (parsed.kind === "problem") { review.problems.set(field.key, priceProblemWords(parsed.problem, options.currency)); continue; }
    if (field.cancelPlanned && options.startsAt !== null) {
      review.problems.set(field.key, "Cancel the planned change on its own first, starting now. Then plan the new one.");
      continue;
    }
    const amountMinor = parsed.kind === "price" ? parsed.amountMinor : null;
    const before = field.current?.amountMinor ?? null;
    const taxMoves = amountMinor !== null && options.taxBasis !== "" && options.taxBasis !== field.current?.taxBasis;
    if (amountMinor === before && !taxMoves && !field.cancelPlanned) continue;
    if (amountMinor !== null && options.taxBasis === "") { review.needsTax = true; continue; }
    const taxBasis = amountMinor === null || options.taxBasis === "" ? null : options.taxBasis;
    review.lines.push({ approvalId: field.approvalId, serving: field.serving, pourMl: field.pourMl, expectedPriceId: field.newestPriceId, amountMinor, taxBasis, startsAt: options.startsAt });
    review.changes.push({
      key: field.key, packageId: field.packageId, label: servingWords(field),
      before: withTax(priceWords(field.current), field.current?.taxBasis ?? null),
      after: withTax(amountMinor === null ? NOT_SOLD : `${options.currency} ${minorDigits(BigInt(amountMinor), options.currency)}`, taxBasis)
        + (!field.next ? "" : options.startsAt === null ? ", and the planned change is cancelled" : ", and a planned change that starts after this is cancelled"),
    });
  }
  return review;
}
const withTax = (words: string, tax: TaxBasis | null) => tax ? `${words} ${TAX_WORDS[tax]}` : words;

/**
 * After a refusal: the current prices replace what was read. Boxes nobody typed in follow them; typed ones stay and
 * are marked, so the person sees the current price next to their own before saving again.
 */
export function rebase(fields: readonly PriceField[], prices: readonly PriceSeries[]): PriceField[] {
  return fields.map((field) => {
    const now = prices.find((item) => item.packageId === field.packageId && item.pourMl === field.pourMl);
    const newestPriceId = now?.newestPriceId ?? null;
    if (newestPriceId === field.newestPriceId) return field;
    const untouched = field.typed === typedFor(field.current);
    return { ...field, current: now?.current ?? null, next: now?.next ?? null, newestPriceId, cancelPlanned: false, moved: true,
      typed: untouched ? typedFor(now?.current ?? null) : field.typed };
  });
}
