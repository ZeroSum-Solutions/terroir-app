import { z } from "zod";

import { catalogEntrySchema, originSchema, storedWordsSchema as stored, vintageSchema, wineIdSchema, wineStyleSchema } from "./naming";

/** What is known about a wine besides its two names. It is a part of `port.ts`, which hands all of it on: import it from there. */

/** What a page says about its wine besides the two names. */
export const FACT_FIELDS = ["style", "country", "region", "grapes"] as const;
export const factFieldSchema = z.enum(FACT_FIELDS);
export type FactField = z.infer<typeof factFieldSchema>;

const fact = { origin: originSchema };
export const wineFactSchema = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("style"), value: wineStyleSchema, ...fact }),
  z.strictObject({ field: z.enum(["country", "region"]), value: stored, ...fact }),
  z.strictObject({ field: z.literal("grapes"), value: z.array(stored).min(1), ...fact }),
]);
export type WineFact = z.infer<typeof wineFactSchema>;

/** Stars from 1 to 5 as a catalog brought them, from people who are not members here. They are never added to members' reviews. */
export const catalogRatingSchema = z.strictObject({ average: z.number().min(1).max(5), count: z.number().int().min(1) });
export type CatalogRating = z.infer<typeof catalogRatingSchema>;

/**
 * One entry of a catalog, for a wine that was found and has no page yet. The names, facts and vintages are those that a page made
 * from it would get. `origin` is the source of everything here, `catalog` and the ratings included.
 * - `wineId` is the page that was made from the entry, as it stands now, or null. A screen then goes to that page.
 * - An entry that is missing, that has no name to show, or whose page a moderator hid is WINES_NOT_FOUND. So is every entry of LWIN
 *   until it is searched.
 */
export const entryViewSchema = z.strictObject({
  entry: catalogEntrySchema, wineId: wineIdSchema.nullable(), producer: stored, name: stored, ...fact,
  /** One for each field that is known, in the order of `FACT_FIELDS`. */ facts: z.array(wineFactSchema).max(FACT_FIELDS.length),
  /** From old to new, then non-vintage. `rating` is null where nobody rated that vintage. */
  vintages: z.array(z.strictObject({ vintage: vintageSchema, rating: catalogRatingSchema.nullable() })),
  /** What a page doesn't keep, in the catalog's own words. What it doesn't know is null, or an empty list. */
  catalog: z.strictObject({
    /** Percent. */ abv: z.number().positive().max(100).nullable(), body: stored.nullable(), acidity: stored.nullable(),
    /** What it goes with. */ dishes: z.array(stored), rating: catalogRatingSchema.nullable(),
  }),
});
export type WineEntry = z.infer<typeof entryViewSchema>;
