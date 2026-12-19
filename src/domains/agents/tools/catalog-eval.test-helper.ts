import { catalogEntry, context, fakePorts, id } from "./fixtures.test-helper";
import { createReadToolRegistry } from "./index";
import type { CatalogEntryRow } from "./ports";

/**
 * Shared by the catalog_search eval and the exact-match invariant suite.
 * Every producer, wine and label name here is synthetic.
 */

/** What the model sends: the name words in `query`; the size, vintage and package the person gave in their own fields. */
export type LookupInput = { query?: string; volumeMl?: number; vintage?: number | "NV"; packageKind?: string };

/** One approved package of its own wine (its own wineId) unless `sameWine` ties it to another. */
export const wine = (n: number, producerName: string, wineName: string, vintageYear: number | null, volumeMl = 750, packageKind = "bottle") =>
  catalogEntry(n, { approvalId: id(800 + n), packageId: id(200 + n), wineId: id(100 + n), producerName, wineName,
    vintageKind: vintageYear === null ? "non_vintage" : "year", vintageYear, volumeMl, packageKind });

/** Another vintage or size of the same wine: its own approval and package, the same wineId (vintages are releases of one wine). */
const sameWine = (row: CatalogEntryRow, of: CatalogEntryRow) => ({ ...row, wineId: of.wineId });
const EXEMPLE = wine(1, "Example Cellars", "Clos Exemple", 2019);

export const CELLAR = {
  exemple19: EXEMPLE,
  exemple19Magnum: sameWine(wine(2, "Example Cellars", "Clos Exemple", 2019, 1500), EXEMPLE),
  exemple18: sameWine(wine(3, "Example Cellars", "Clos Exemple", 2018), EXEMPLE),
  syntheses: wine(4, "Example Cellars", "Les Synthèses", 2018),
  brut: wine(5, "Château d'Essai", "Brut Réserve", null),
  blancDeBlancs: wine(6, "Château d'Essai", "Blanc de Blancs", 2015),
  blancsDeNoirs: wine(7, "Château d'Essai", "Blancs de Noirs", 2015),
  rosemary: wine(8, "Synthetic Estate", "Rosemary Hill", 2021),
  riesling: wine(9, "Synthetic Estate", "Riesling", 2019, 2000),
  koshu: wine(10, "Synthetic Estate", "甲州", 2019),
  planA18: wine(11, "Synthetic Estate", "Plan A", 2018),
  planB19: wine(12, "Synthetic Estate", "Plan B", 2019),
  cuvee2000: wine(13, "Synthetic Estate", "Cuvée 2000", 2019),
  lot28: wine(14, "Synthetic Estate", "Lot 28", 2020),
} as const;

/** Small catalogs for the review probes: each case names the rows it runs against. */
export const PROBES = {
  pinotNoir18: wine(21, "Estate", "Pinot Noir", 2018),
  pinotGris19: wine(22, "Noir Estate", "Pinot Gris", 2019),
  sec18: wine(23, "Synthetic Estate", "Sec", 2018),
  demiSec19: wine(24, "Synthetic Estate", "Demi-Sec", 2019),
  cuvee1999: wine(25, "Synthetic Estate", "Cuvée 1999", 2000),
  brutOne500: wine(26, "Synthetic Estate", "Brut 1", null, 500),
  brut1500: wine(27, "Synthetic Estate", "Brut", null, 1500),
  roseCan: wine(28, "Estate", "Rosé", null, 250, "can"),
  roseBottle: wine(29, "Can Estate", "Rosé", null, 750, "bottle"),
  madeiraNamed: wine(30, "Synthetic Lodge", "Madeira 1890", 1900),
  madeiraAged: wine(31, "Synthetic Lodge", "Madeira", 1890),
  brutCl18: wine(32, "Synthetic Estate", "Brut CL", 2018),
  brut19: wine(33, "Synthetic Estate", "Brut", 2019),
  canNamed: wine(34, "Synthetic Estate", "Can", null),
  splitProducer: wine(35, "Synthetic", "Estate Reserve", 2020),
  splitWine: wine(36, "Synthetic Estate", "Reserve", 2020),
  roseAccent: wine(37, "Synthetic Estate", "Rosé", null),
  rosePlain: wine(38, "Synthetic Estate", "Rose", null),
  dash: wine(39, "Synthetic Estate", "-", null),
  // Round 2, B1: a wine whose name holds a number and a unit.
  brutNv500: wine(41, "Synthetic Estate", "Brut", null, 500),
  brut50cl: wine(42, "Synthetic Estate", "Brut 50cl", 2019, 500),
  brut375: wine(43, "Synthetic Estate", "Brut", null, 375),
  brut375ml: wine(44, "Synthetic Estate", "Brut 375 ml", null, 375),
  prosecco200: wine(45, "Synthetic Estate", "Prosecco", null, 200),
  prosecco20cl: wine(46, "Synthetic Estate", "Prosecco 20cl", null, 200),
  // Round 2, B2: a decimal size next to a wine with a short number in its name.
  brut37: wine(47, "Synthetic Estate", "Brut 37", null, 50),
  brut187: wine(48, "Synthetic Estate", "Brut", null, 187),
  brut18: wine(49, "Synthetic Estate", "Brut 18", null, 750),
  // Two names that differ only in the space between a number and its letters.
  lot50Spaced: wine(50, "Synthetic Estate", "Lot 50 cl", null, 500),
  lot50: wine(51, "Synthetic Estate", "Lot 50cl", null, 500),
} as const;

export const ROWS = { ...CELLAR, ...PROBES };
export type Name = keyof typeof ROWS;

/** Every catalog the eval runs against. The invariant suite sweeps each of them. */
export const CATALOGS = {
  cellar: Object.keys(CELLAR) as Name[],
  plans: ["planA18", "planB19"],
  planB: ["planB19"],
  pinots: ["pinotNoir18", "pinotGris19"],
  secs: ["sec18", "demiSec19"],
  cuvee1999: ["cuvee1999"],
  lot28: ["lot28"],
  bruts: ["brutOne500", "brut1500"],
  roses: ["roseCan", "roseBottle"],
  canOrCanned: ["canNamed", "roseCan"],
  madeiras: ["madeiraNamed", "madeiraAged"],
  cl: ["brutCl18", "brut19"],
  sameWords: ["splitProducer", "splitWine"],
  rosesSameProducer: ["roseAccent", "rosePlain"],
  dash: ["dash"],
  unitInName: ["brutNv500", "brut50cl"],
  unitInNameSpaced: ["brut375", "brut375ml"],
  unitInNameCl: ["prosecco200", "prosecco20cl"],
  decimalHalf: ["brut375", "brut37"],
  decimalSplit: ["brut187", "brut18"],
  spacedUnit: ["lot50Spaced", "lot50"],
} satisfies Record<string, Name[]>;
export type CatalogName = keyof typeof CATALOGS;

export const rowsOf = (catalog: CatalogName) => CATALOGS[catalog].map((name) => ROWS[name]);
const nameOf = new Map(Object.entries(ROWS).map(([name, row]) => [row.approvalId, name as Name]));

export type Lookup = { match: string; matched: number; wines: Name[]; wineIds: string[] };

/** catalog_search as the turn calls it: through the registry, so the input meets the tool's own schema. */
export async function lookup(rows: readonly CatalogEntryRow[], input: LookupInput): Promise<Lookup> {
  const registry = createReadToolRegistry(fakePorts({ catalog: [...rows] }).ports);
  const result = await registry.run(context({ maxRows: 1000 }), "catalog_search", input);
  const data = result.data as { match: string; matched: number; wines: { approvalId: string; wineId: string }[] };
  return { match: data.match, matched: data.matched, wines: data.wines.map((row) => nameOf.get(row.approvalId)!).sort(),
    wineIds: [...new Set(data.wines.map((row) => row.wineId.toLowerCase()))] };
}

/** The structured fields that describe `row`, as the model would fill them. */
export function fieldsOf(row: CatalogEntryRow): Required<Omit<LookupInput, "query">> {
  return { volumeMl: row.volumeMl, vintage: row.vintageKind === "year" ? row.vintageYear! : "NV", packageKind: row.packageKind };
}
