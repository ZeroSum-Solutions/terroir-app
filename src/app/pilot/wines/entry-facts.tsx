import Link from "next/link";

import { vintageWords, type CatalogRating, type Origin, type Vintage, type WineEntry } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { CARD } from "../setup/setup-api";
import { Stars } from "./wine-totals";
import { CHOSEN, OTHER } from "./wine-facts";
import { entryAddress } from "./wines-api";

type Year = WineEntry["vintages"][number];
/** Some wines have fifty vintages or more. The newest ones stand open. */
const NEWEST = 12;
const inWords = (vintage: Vintage) => vintage === "non_vintage" ? "Non-vintage" : vintageWords(vintage);
const counted = (count: number, source: string) => `${count.toLocaleString("en")} ${source} ${count === 1 ? "rating" : "ratings"}`;

/** What people elsewhere gave it. It always names them, so that nobody takes it for the reviews of members. */
export function CatalogStars({ rating, origin }: { rating: CatalogRating | null; origin: Origin }) {
  return rating === null ? null : <p className="mt-xs flex flex-wrap gap-x-sm text-control"><Stars average={rating.average} /><span className="text-ink-soft">{counted(rating.count, origin.name)}</span></p>;
}

/** One vintage, or the wine as a whole, each at an address of its own. */
export function EntryVintages({ entry: { entry, vintages, origin }, chosen }: { entry: WineEntry; chosen: Year | null }) {
  if (vintages.length === 0) return null;
  const choice = (vintage: Vintage | null) => {
    const href = entryAddress(entry, vintage), now = (chosen?.vintage ?? null) === vintage;
    return <li key={vintage}><Link href={href} scroll={false} onClick={guarded(href)} aria-current={now ? "true" : undefined} className={now ? CHOSEN : OTHER}>{vintage === null ? "All" : inWords(vintage)}</Link></li>;
  };
  const newest = vintages.slice(-NEWEST), older = vintages.slice(0, -NEWEST);
  return (
    <section aria-labelledby="wine-vintages">
      <h2 id="wine-vintages" className="font-serif text-subheading">Vintages</h2>
      <ul className="mt-sm flex flex-wrap gap-xs">{choice(null)}{newest.map(({ vintage }) => choice(vintage))}</ul>
      {older.length > 0 ? (
        <details className="mt-sm" open={chosen !== null && older.includes(chosen) ? true : undefined}>
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium underline underline-offset-2 focus-ring">{older.length === 1 ? "1 older vintage" : `${older.length} older vintages`}</summary>
          <ul className="mt-xs flex flex-wrap gap-xs">{older.map(({ vintage }) => choice(vintage))}</ul>
        </details>
      ) : null}
      {chosen === null ? null : chosen.rating ? <CatalogStars rating={chosen.rating} origin={origin} /> : <p className="mt-xs text-ink-soft">{origin.name} has no ratings of this vintage.</p>}
    </section>
  );
}

/** What only the catalog says about it, in its own words. */
export function CatalogFacts({ entry: { catalog: { abv, body, acidity }, origin } }: { entry: WineEntry }) {
  const facts = [["Alcohol", abv === null ? null : `${abv}%`], ["Body", body], ["Acidity", acidity]].filter(([, value]) => value !== null);
  if (facts.length === 0) return null;
  return (
    <section className={CARD} aria-labelledby="wine-catalog">
      <h2 id="wine-catalog" className="font-serif text-subheading">In the glass</h2>
      <dl className="mt-md grid gap-sm">
        {facts.map(([label, value]) => <div key={label} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-sm"><dt className="text-ink-soft">{label}</dt><dd className="font-medium wrap-anywhere">{value}</dd></div>)}
      </dl>
      <p className="mt-sm text-body-sm text-ink-soft">From {origin.name}, about this wine in general. A vintage can differ.</p>
    </section>
  );
}
