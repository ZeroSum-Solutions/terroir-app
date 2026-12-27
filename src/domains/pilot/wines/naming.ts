import { z } from "zod";

/**
 * How every lane names a wine, and how anything about a wine shows where it comes from. It is a part of `port.ts`, which hands
 * all of it on: import it from there.
 */

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Words already stored, or a catalog's own. A read never refuses them, so one odd row can't close a page. */
export const storedWordsSchema = z.string().min(1);

/** The `id` in `/pilot/wines?id=`. */
export const wineIdSchema = id;
/** One vintage of one page: the `edition` in `/pilot/wines?id=&edition=`. */
export const editionIdSchema = id;
export const VINTAGE_MIN = 1800;
export const VINTAGE_MAX = 2200;
export const yearSchema = z.number().int().min(VINTAGE_MIN).max(VINTAGE_MAX);
/**
 * The bounds of `pilot_releases`. A vintage that nobody gave or knows is null beside this, and `editionId: null`. It never has
 * an edition of its own, or there would be two ways to say the same thing: two reviews by one person, or two filters.
 */
export const vintageSchema = z.union([yearSchema, z.literal("non_vintage")]);
export type Vintage = z.infer<typeof vintageSchema>;

/**
 * How a command of any lane says which wine. The lane's database function passes both ids to `wine_now`, refuses when that
 * answers nothing, and stores what it answers. Stored ids are never rewritten: a page that was merged since is resolved on
 * every read.
 */
export const pickedWineSchema = z.strictObject({ wineId: wineIdSchema, editionId: editionIdSchema.nullable() });
export type PickedWine = z.infer<typeof pickedWineSchema>;

/** One axis, as the restaurant side records it, with `dessert`. A sparkling rosé is `sparkling`. */
export const WINE_STYLES = {
  red: "Red", white: "White", rose: "Rosé", sparkling: "Sparkling", dessert: "Dessert", fortified: "Fortified",
} as const;
export type WineStyle = keyof typeof WINE_STYLES;
export const wineStyleSchema = z.enum(Object.keys(WINE_STYLES) as [WineStyle, ...WineStyle[]]);

/**
 * How any answer names a wine, from `name_wine`. The ids are those of the page and the vintage that stand now, so they can
 * differ from the stored ones. `name_wine` answers null once a moderator hid the page: the lane then leaves the wine out or
 * says that it was removed, and never keeps a copy of the name. A tasting that is still blind leaves out the ids too.
 */
export const namedWineSchema = z.strictObject({
  ...pickedWineSchema.shape, producer: storedWordsSchema, name: storedWordsSchema, vintage: vintageSchema.nullable(), style: wineStyleSchema.nullable(),
});
export type NamedWine = z.infer<typeof namedWineSchema>;
export function vintageWords(vintage: Vintage): string {
  return vintage === "non_vintage" ? "non-vintage" : String(vintage);
}
/** A wine in one line: "Clos Exemple, Cuvée Modèle, 2019". An unknown vintage is left out. */
export function wineWords({ producer, name, vintage }: Pick<NamedWine, "producer" | "name" | "vintage">): string {
  return [producer, name, ...(vintage === null ? [] : [vintageWords(vintage)])].join(", ");
}

/**
 * How sure we are, wherever something about a wine is shown with its source.
 *   high    a moderator compared it with a label or with the producer's own words
 *   medium  a named source says it about exactly this wine, and nobody here has checked it
 *   low     a member typed it, or it was tied to this wine by its name only
 */
export const CONFIDENCE = { high: "Checked", medium: "From its source, not checked", low: "Not checked yet" } as const;
export const confidenceSchema = z.enum(["high", "medium", "low"]);
/** Where a fact comes from. `licence` is null when the source states none, or when it was typed here. */
export const originSchema = z.strictObject({
  name: storedWordsSchema, url: z.url({ protocol: /^https$/ }).nullable(), licence: storedWordsSchema.nullable(), confidence: confidenceSchema,
});
export type Origin = z.infer<typeof originSchema>;

/** The credit that goes with every fact from a catalog, word for word. */
export const CATALOGS = {
  xwines: { name: "X-Wines", url: "https://github.com/rogerioxavier/X-Wines", licence: "CC0 1.0" },
  lwin: { name: "LWIN, © Liv-ex Ltd", url: "https://www.liv-ex.com/lwin/", licence: "CC BY 4.0" },
} as const satisfies Record<string, Omit<Origin, "confidence">>;
export type Catalog = keyof typeof CATALOGS;
export const MEMBER_ORIGIN = { name: "Added by a member", url: null, licence: null } as const satisfies Omit<Origin, "confidence">;

/**
 * One row of a catalog. The id is compared as text, so one that is too big or starts with a zero is just not there.
 * What an entry says, wherever this port speaks of it:
 * - `xwines`, by `xwines_catalog.wine_id`: `winery_name`, `name`, `type` ("Dessert/Port" is fortified), `country`, `region_name`,
 *   `grapes`, `vintages` and `has_non_vintage`.
 * - `lwin`, by `lwin_catalog.lwin_id`: `country`, `region`, no grapes and no vintages. `display_name` holds the producer and the
 *   name, as in "Domaine Exemple, Côte Fictive". When the part before the first comma is `producer`, or one word and then
 *   `producer`, and more follows, that part is the producer and the rest is the name. Otherwise the producer is `producer` and
 *   the name is all of `display_name`. Case and accents don't count for this. The style is fortified for `type` "Fortified
 *   Wine", else red for the colour "Red", else null: its "White" and "Rose" also hold sparkling wines.
 * Any other style is null, blank words and LWIN's "NA" are null, and a year outside the bounds is left out.
 */
export const catalogEntrySchema = z.strictObject({ catalog: z.enum(["xwines", "lwin"]), entryId: z.string().regex(/^[0-9]{1,18}$/) });
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
