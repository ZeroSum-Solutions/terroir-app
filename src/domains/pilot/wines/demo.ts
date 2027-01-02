import type { DemoSoFar, DemoStep } from "@/lib/pilot/demo";
import { demoPackage } from "../collection/demo";
import { winesResultSchema, type TypedWine, type WinesCommand } from "./port";

type DemoWine = "hill_red" | "lantern_white" | "harbour_sparkling" | "hill_red_again";
/** One of the pages, with the vintage it was added with. */
export function demoWine({ answerTo }: DemoSoFar, name: DemoWine): { wineId: string; editionId: string | null } {
  const answer = winesResultSchema.parse(answerTo(`wines/${name}`));
  if (answer.kind !== "add_wine" || answer.result.outcome === "choose") throw new Error(`there are other pages with the names of ${name}`);
  const { wineId, editionId } = answer.result.wine;
  return { wineId, editionId };
}

const page = (wine: TypedWine, vintage: number | "non_vintage"): DemoStep<WinesCommand>["command"] => () => ({ kind: "add_wine", wine, vintage, notThese: [] });
const own = (name: "hill_red" | "lantern_white"): DemoStep<WinesCommand>["command"] => (soFar) =>
  ({ kind: "link", owner: { tenantId: soFar.tenantId("mira"), venueId: null }, packageId: demoPackage(soFar, name), wineId: demoWine(soFar, name).wineId });

/** The producers and the wines are invented. The regions and the grapes are real, so that a page can say how such a wine usually tastes. */
export const demo: DemoStep<WinesCommand>[] = [
  { name: "hill_red", by: "joss", command: page({ producer: "Tolland Hill", name: "Hill Red", style: "red", country: "France", region: "Languedoc", grapes: ["Syrah", "Grenache"] }, 2019) },
  { name: "hill_red_2021", by: "joss", command: (soFar) => ({ kind: "add_vintage", wineId: demoWine(soFar, "hill_red").wineId, vintage: 2021 }) },
  { name: "lantern_white", by: "mira", command: page({ producer: "Farrow and Quill", name: "Lantern White", style: "white", country: "Germany", region: "Mosel", grapes: ["Riesling"] }, 2022) },
  { name: "harbour_sparkling", by: "ines", command: page({ producer: "Penhallow Harbour", name: "Harbour Sparkling", style: "sparkling", country: "United Kingdom", region: "Sussex", grapes: ["Chardonnay", "Pinot Noir"] }, "non_vintage") },
  { name: "mira_has_hill_red", by: "mira", command: own("hill_red") },
  { name: "mira_has_lantern_white", by: "mira", command: own("lantern_white") },
  // A second page of one wine, for the moderator to decide about.
  { name: "hill_red_again", by: "ines", command: page({ producer: "Tolland Hill Estate", name: "Hill Red", style: "red", country: "France", region: null, grapes: [] }, 2020) },
  { name: "one_hill_red", by: "mira", command: (soFar) => ({ kind: "suggest_merge", wineId: demoWine(soFar, "hill_red_again").wineId, intoId: demoWine(soFar, "hill_red").wineId }) },
];
