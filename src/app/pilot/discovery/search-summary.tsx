import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import type { LeftOutWine, WineSearch } from "@/domains/wine-knowledge/find-wines";
import { plural, wineLabel } from "./discovery-words";
import { GuideNote } from "./why-match";

const leftOutWords = (wine: LeftOutWine) => wine.reason === "sources_disagree"
  ? `sources disagree about ${wine.fields.join(", ")}` : `${wine.fields.join(", ")} not recorded`;

/** How the search was read, above the results. */
export function ReadAs({ search }: { search: WineSearch }) {
  return <div className="text-control">
    {search.understood.length ? <p className="mt-xs text-ink-soft">Read as: {search.understood.join(" · ")}.</p> : null}
    {search.notUsed.length ? <p className="mt-xs text-ink-soft">Not used: {search.notUsed.map(word => `“${word}”`).join(", ")}. No label in stock or recorded fact answers it.</p> : null}
  </div>;
}

/** Below the results: what the guide is, and which wines in stock the search could not judge. */
export function SearchLimits({ search, stock }: { search: WineSearch; stock: readonly AdviceCandidate[] }) {
  const byId = new Map(stock.map(wine => [wine.packageId, wine]));
  return <div className="mt-md text-control">
    {search.usesGuide && search.matches.length ? <GuideNote /> : null}
    {search.leftOut.length ? <details className="mt-sm">
      <summary>{plural(search.leftOut.length, "wine", "wines")} left out because the records can’t answer this</summary>
      <ul className="mt-xs space-y-xs">{search.leftOut.map(wine => {
        const candidate = byId.get(wine.packageId);
        return candidate ? <li key={wine.packageId}>{wineLabel(candidate)}: {leftOutWords(wine)}.</li> : null;
      })}</ul>
    </details> : null}
  </div>;
}
