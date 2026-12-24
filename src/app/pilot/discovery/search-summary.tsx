import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import type { LeftOutWine, WineSearch } from "@/domains/wine-knowledge/find-wines";
import { listWords } from "@/domains/wine-knowledge/plain-words";
import { SUMMARY, plural, wineLabel } from "./discovery-words";
import { GuideNote } from "./why-match";

const LEFT_OUT: Record<LeftOutWine["reason"], (wine: LeftOutWine) => string> = {
  facts_not_recorded: wine => `${wine.fields.join(", ")} not recorded`,
  vintage_unknown: () => "its vintage is not known, so it may not be the one you asked for",
  grapes_unclear: () => "its recorded grapes don’t say clearly enough",
  refused_on_label: wine => `its label says ${quoted(wine.words ?? [])}, which you asked to avoid`,
  sources_disagree: wine => `sources disagree about ${wine.fields.join(", ")}`,
  recorded_otherwise: wine => `its recorded ${listWords(wine.fields, "and")} ${wine.fields.length === 1 || wine.fields.length === 0 ? "is" : "are"} not what you asked for`,
  does_not_suit: wine => `by the pairing guide it does not suit ${listWords(wine.dishes ?? ["this dish"], "or")}`,
  not_the_name: () => "its label doesn’t have the name you typed",
};
const quoted = (words: readonly string[]) => words.map(word => `“${word}”`).join(", ");

/** How the search was read, above the results. */
export function ReadAs({ search }: { search: WineSearch }) {
  return <div className="text-control">
    {search.understood.length ? <p className="mt-3xs text-ink-soft">Read as: {search.understood.join(" · ")}.</p> : null}
    {search.notUsed.length ? <p className="mt-3xs text-ink-soft">Not used: {quoted(search.notUsed)}. No label in stock or recorded fact answers it.</p> : null}
    {search.didYouMean.length ? <p className="mt-3xs text-ink-soft">Did you mean {quoted(search.didYouMean)}? Type it that way to search for it.</p> : null}
    {search.unclear.length ? <p className="mt-3xs text-ink-soft">It isn’t clear whether you want {quoted(search.unclear)} or not, so the search ignored it. Say it another way, such as “not sweet”.</p> : null}
  </div>;
}

/** Below the results: what the guide is, and why other wines in stock are not in the results. */
export function SearchLimits({ search, stock }: { search: WineSearch; stock: readonly AdviceCandidate[] }) {
  const byId = new Map(stock.map(wine => [wine.packageId, wine]));
  return <div className="mt-md text-control">
    {search.usesGuide && (search.matches.length || search.nearest?.matches.length) ? <GuideNote /> : null}
    {search.leftOut.length ? <details className="mt-sm">
      <summary className={SUMMARY}>{plural(search.leftOut.length, "wine", "wines")} left out, and why</summary>
      <ul className="mt-xs space-y-xs">{search.leftOut.map(wine => {
        const candidate = byId.get(wine.packageId);
        return candidate ? <li key={wine.packageId}>{wineLabel(candidate)}: {LEFT_OUT[wine.reason](wine)}.</li> : null;
      })}</ul>
    </details> : null}
  </div>;
}
