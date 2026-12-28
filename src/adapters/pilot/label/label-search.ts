import type { LabelFound } from "@/domains/pilot/label/port";
import { lookupsFor, matchWines, type LabelLookup } from "@/domains/pilot/label/rules";
import type { WinesRead } from "@/domains/pilot/wines/port";

type Search<No> = (lookup: LabelLookup) => Promise<{ value: WinesRead<"find"> } | { refused: No }>;

/** Everything that Wines' `find` is asked for these words, put together. One answer that is missing would make the others look like all there is. */
export async function findLabelWines<No>(words: string, search: Search<No>): Promise<{ value: LabelFound } | { refused: No }> {
  const answers = await Promise.all(lookupsFor(words).map(search));
  const found: WinesRead<"find">[] = [];
  for (const answer of answers) {
    if ("refused" in answer) return answer;
    found.push(answer.value);
  }
  const catalogs = [...new Set(found.flatMap((one) => one.catalogs))];
  return { value: { words, matches: matchWines(words, found.flatMap(({ wines }) => wines)), catalogs } };
}
