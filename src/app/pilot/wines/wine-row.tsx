import Link from "next/link";

import { CATALOGS, FITS, WINE_STYLES, type Fit, type FoundWine } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { Source } from "./wine-facts";
import { StyleBottle } from "./wine-photo";
import { TotalsLine, type WineTotals } from "./wine-totals";
import { entryAddress, wineAddress } from "./wines-api";

/** A wine that has a page, as a list names it. */
export type WinePageRow = Omit<Extract<FoundWine, { from: "page" }>, "fit"> & { fit?: Fit | null };
/** A wine that only a catalog lists. */
type EntryRow = Extract<FoundWine, { from: "catalog" }>;

export function yearsOf(years: WinePageRow["years"]): string | null {
  if (years === null) return null;
  return years.first === years.last ? `Vintage ${years.first}` : `Vintages ${years.first} to ${years.last}`;
}

/** One wine in a list, and the way to its page. It says how well it fits the words, and never that it is the one. */
export function WineRow({ wine, saysSource = true, totals }: { wine: WinePageRow | EntryRow; /** What members rated and paid, if anything is known. */ totals?: WineTotals; /** False where the list says it once for every row. */ saysSource?: boolean }) {
  const { producer, name, style, region, country, years, fit } = wine, isPage = wine.from === "page";
  const href = isPage ? wineAddress({ wineId: wine.wineId, editionId: null }) : entryAddress(wine.entry, null);
  const about = [style && WINE_STYLES[style], region, country].filter(Boolean).join(", "), listed = yearsOf(years);
  return (
    <li tabIndex={-1} className="py-md focus-ring">
      <Link href={href} onClick={guarded(href)} className="grid min-h-11 grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-md rounded-md text-control focus-ring">
        <span className="flex h-24 items-center justify-center"><StyleBottle style={style} id={isPage ? wine.wineId : wine.entry.entryId} className="h-24 w-auto" /></span>
        <span className="block">
        <span className="block font-serif text-subheading underline-offset-4 hover:underline wrap-anywhere">{name}</span>
        <span className="block font-medium wrap-anywhere">{producer}</span>
        {about ? <span className="block text-ink-soft wrap-anywhere">{about}</span> : null}
        <TotalsLine totals={totals} />
        {listed ? <span className="block text-ink-soft">{listed}</span> : null}
        {fit ? <span className="block text-ink-soft">{FITS[fit]}</span> : null}
        {isPage ? null : <span className="block text-body-sm text-ink-soft">From {CATALOGS[wine.entry.catalog].name}</span>}
        </span>
      </Link>
      {saysSource && isPage ? <Source origin={wine.origin} /> : null}
    </li>
  );
}
