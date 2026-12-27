import { z } from "zod";

import { NAME_FORBIDDEN } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";

import {
  catalogEntrySchema, editionIdSchema, namedWineSchema, originSchema, pickedWineSchema, storedWordsSchema as stored, vintageSchema, wineIdSchema,
  wineStyleSchema, yearSchema as year,
} from "./naming";

/** Ids, vintages, names, sources and catalogs: what every lane that names a wine reads. */
export * from "./naming";
/** What a route answers when the database says no. */
export * from "./refusals";

/**
 * Wines port, lane L4: one page for each wine, its vintages, and the links from people's own wines to it. It is also the
 * request to lane S for the `wine_pages` migration. The schemas say what goes in and comes out. What the database must do
 * beyond them stands beside the schema it belongs to, and the functions are listed at the end.
 *
 * - A page is one wine of one producer: no vintage, no size. Its id never changes and is never used again.
 * - A page belongs to nobody. It keeps the member id of whoever added it, for `is_party` and `item_facts`, and no answer ever
 *   says who that was. It has no audience and no block works on it, so everyone gets the same answer.
 * - Pages come from people. A catalog entry has a page once a member adds it. Nothing is made while somebody only reads.
 * - No name decides that two wines are the same. A person does, for a page, a link and a merge. Equal names only lead to a
 *   question: two estates can share most of a name, and one estate can sell a red and a white under the same one.
 */

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.iso.datetime({ precision: 6 });
const count = z.number().int().min(1);
/** Long enough for the sort keys, two names of 100 letters among them, in base64 at four bytes a letter. */
const cursor = z.string().min(1).max(1600).regex(/^[^\u0000-\u001f]*$/);

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/wines */

export const WINE_TEXT_MAX = 200;
export const GRAPES_MAX = 20;
/** Typed words. Spaces are tidied here. The database refuses what isn't tidy, and what this refuses. */
const typed = (most: number) => z.string().transform((text) => text.replace(/\s+/gu, " ").trim())
  .pipe(z.string().min(1).max(most).refine((text) => /[\p{L}\p{Nd}]/u.test(text) && !NAME_FORBIDDEN.test(text) && !hasLoneSurrogate(text)));
const grapes = z.array(typed(100)).max(GRAPES_MAX).refine((list) => new Set(list.map((grape) => grape.toLowerCase())).size === list.length);

/** A wine as somebody read it off a label. What they don't know is null, or an empty list, and never a guess. */
export const typedWineSchema = z.strictObject({
  producer: typed(WINE_TEXT_MAX), name: typed(WINE_TEXT_MAX), style: wineStyleSchema.nullable(),
  country: typed(100).nullable(), region: typed(WINE_TEXT_MAX).nullable(), grapes,
});
export type TypedWine = z.infer<typeof typedWineSchema>;

/** What a page says about its wine besides the two names. */
export const FACT_FIELDS = ["style", "country", "region", "grapes"] as const;
export const factFieldSchema = z.enum(FACT_FIELDS);
export type FactField = z.infer<typeof factFieldSchema>;

/** The names and facts of one page as one read gave them, each with its source, its confidence and whether it was checked: a
 * digest that changes whenever any of them does, so also after a check that dropped nothing. */
export const factsVersionSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** How often one person may do a thing in a rolling hour: the rows this migration adds to `write_allowances`. */
export const WINES_HOURLY_ALLOWANCES = { add_wine: 60, add_vintage: 60, suggest_merge: 20 } as const;
/** How many pages with the same names somebody who adds a wine is shown at a time, and how many they can say no to. */
export const SAME_NAMES_MAX = 10;
export const NOT_THESE_MAX = 100;

/** Whose wine: a person's own cellar (`venueId` null), or a restaurant. Both ids are checked against the caller's own grants. */
export const wineOwnerSchema = z.strictObject({ tenantId: id, venueId: id.nullable() });
export type WineOwner = z.infer<typeof wineOwnerSchema>;
const ownWine = { owner: wineOwnerSchema, packageId: id };

export const winesCommandSchema = z.discriminatedUnion("kind", [
  /**
   * Adds a page, from a catalog entry or typed, and with it the vintage if one is given.
   * - An entry that has a page already, merged or not, answers that page: `already_there`. An entry has one page at most. The
   *   vintage that was asked for is added to it if it lacks it, as `add_vintage` does.
   * - Otherwise pages with the same two names are answered first and nothing is added: `choose`. When the person says that
   *   theirs is another wine, the same command goes again under a new key with all of those in `notThese`. Only a page that
   *   isn't in that list makes the answer `choose` again. Two people adding one wine at once are taken in turn. Names are the
   *   same when `identity_normalize_text` says so, or in small letters where that leaves nothing, as for another alphabet.
   * - An entry without a producer or a name can't be added, nor one whose page a moderator hid: WINES_NOT_FOUND.
   * - From an entry the page takes the two names, the facts and every vintage the entry lists. The page keeps the names, which
   *   are never null, and the vintages. An entry's facts are read, not copied, until somebody checks the page, so a newer
   *   catalog shows at once. Typed facts are kept on the page. Nothing can be edited yet: `check_wine` only drops facts.
   */
  z.strictObject({
    kind: z.literal("add_wine"), wine: z.union([catalogEntrySchema, typedWineSchema]), vintage: vintageSchema.nullable(),
    notThese: z.array(wineIdSchema).max(NOT_THESE_MAX),
  }),
  /**
   * Adds a vintage that the page lacks. A year that hasn't come yet is WINES_YEAR_AHEAD, here and in `add_wine`. An edition keeps
   * where it came from: the page's entry, or a member. A merge copies that along, and no check changes it.
   */
  z.strictObject({ kind: z.literal("add_vintage"), wineId: wineIdSchema, vintage: vintageSchema }),
  /**
   * Says that one's own wine is this wine. A typed name only suggests a link: the person picks the page, and this is their yes.
   * - A personal wine is the caller's own (`pilot_packages.private_owner_tenant_id`), with the collection right. A restaurant's
   *   needs an approval in force at that venue, and there both the right to see its stock and the service right: what `mine`
   *   shows with `canLink`. Anything else is WINES_OWN_NOT_FOUND, for any id. The grants and the approval are locked before they
   *   are read, so none can be taken away while the link is made.
   * - One link stands for each owner (the tenant) and `pilot_releases` row, so every size of a wine and every venue of the
   *   business share it. Another page replaces it. The row keeps who confirmed it, when, and whether it still stands. It
   *   needs no source and no confidence, because only a person makes a link.
   * - It names no vintage, because the release has its own. The edition is the page's vintage of the same year, or its
   *   non-vintage for a release that is one, looked up on every read. It is null while the page lacks it, or when the release
   *   gives no vintage.
   * - It shares nothing: only those who may see that wine see its link. So it never asks `assert_can_act`, and needs no
   *   profile, age answer or allowance. For the same reason the answer holds the page's ids and not its names.
   */
  z.strictObject({ kind: z.literal("link"), ...ownWine, wineId: wineIdSchema }),
  /**
   * Takes back the link to this page, by any of its ids. A wine that somebody linked to another page meanwhile keeps that link,
   * and the answer is `unchanged`: whoever pressed was looking at an old list. It asks for the same rights as `link`, under the
   * same locks. A page that is hidden, or that never was, is no refusal: one's own link to a hidden page can be taken back, and
   * an id without a link answers `unchanged`, so the answer says nothing about the page.
   */
  z.strictObject({ kind: z.literal("unlink"), ...ownWine, wineId: wineIdSchema }),
  /**
   * Says that two pages are one wine. `wineId` would go and `intoId` would stay. The pair waits once, whichever way round. Both
   * must stand: one that is missing or hidden is WINES_NOT_FOUND, one that was merged since is WINES_MERGE_GONE, because the
   * person compared a page that is no longer there. The same id twice is WINES_SAME_PAGE.
   */
  z.strictObject({ kind: z.literal("suggest_merge"), wineId: wineIdSchema, intoId: wineIdSchema }),
  /**
   * For moderators, as `check_wine` is: `moderator_refusal`, and WINES_NOT_FOUND for whoever suggested the merge or added
   * either page, also under an earlier member id. A yes needs both pages to stand and to show, or it is WINES_MERGE_GONE. A no
   * needs only that the suggestion still waits, so a pair with a hidden page can be refused.
   * A merge gives the page that stays every vintage it lacks. The other one keeps its row and a pointer, for good. Its facts
   * are no longer shown. Every other suggestion about it ends. One internal function does all this, so that a later migration
   * can add to it. The decision is kept, append-only, with who made it. Nothing here takes a merge back.
   */
  z.strictObject({ kind: z.literal("decide_merge"), mergeId: id, accept: z.boolean() }),
  /**
   * The moderator compared the page with a label or the producer's own words. The `wrong` facts go, and the names and the other
   * facts become `high`. From then on the page keeps its own copy of the facts, with their source, and a newer catalog doesn't
   * change what was checked. A second check can only drop more. Whoever added the page gets WINES_OWN_PAGE, also under an earlier
   * member id. Each check is kept, append-only, with who made it and what it dropped. The check is for the page that was read, so
   * an id that was merged since is WINES_MERGE_GONE. `seen` is the `factsVersion` of that read: when the names or the facts are
   * others by now, as after a newer catalog or another check, it is WINES_FACTS_CHANGED. The page lock doesn't hold the catalog
   * still, so one statement reads the facts once, and that one reading is both compared with `seen` and copied to the page. A
   * merge never carries a check over.
   */
  z.strictObject({
    kind: z.literal("check_wine"), wineId: wineIdSchema, seen: factsVersionSchema,
    wrong: z.array(factFieldSchema).max(FACT_FIELDS.length).refine((fields) => new Set(fields).size === fields.length),
  }),
]);
export type WinesCommand = z.infer<typeof winesCommandSchema>;

/**
 * `accountId` is the account the page shows. It can only stop a command (ACCOUNT_CHANGED), never choose whose it is. The same
 * key with the same command gives the first answer again with `replayed: true`, before anything else is asked. With another
 * command it is WINES_KEY_CONFLICT. Next `add_wine`, `add_vintage` and `suggest_merge` ask `assert_can_act`, with the command as
 * the action and `wine_page` as the kind, before they look at any page: their answers name wines, and so need the age answer.
 * The first answer is kept with ids and no names. A repeat of `add_wine` or `add_vintage` names the wine as it stands now, and is
 * WINES_NOT_FOUND once its page is hidden. Any other repeat is the first answer unchanged. `choose` changed nothing, so it is
 * not kept, and the same key asks afresh.
 */
export const winesRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: winesCommandSchema });
export type WinesRequest = z.infer<typeof winesRequestSchema>;

/** Which years a page or an entry has, for a row in a list. Null when it lists none. */
const yearsSchema = z.strictObject({ first: year, last: year }).refine(({ first, last }) => first <= last).nullable();
const row = {
  producer: stored, name: stored, style: wineStyleSchema.nullable(), country: stored.nullable(), region: stored.nullable(), years: yearsSchema,
};
/** `origin` is that of the names and the facts. The years can have others, which the page itself shows. */
const pageRow = z.strictObject({ from: z.literal("page"), wineId: wineIdSchema, checked: z.boolean(), origin: originSchema, ...row });

const answered = { version: z.literal(1), operationKey: id, replayed: z.boolean() };
const added = z.enum(["added", "already_there"]);
export const winesResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...answered, kind: z.literal("add_wine"), result: z.discriminatedUnion("outcome", [
      z.strictObject({ outcome: added, wine: namedWineSchema }),
      z.strictObject({ outcome: z.literal("choose"), pages: z.array(pageRow).min(1).max(SAME_NAMES_MAX) }),
    ]),
  }),
  z.strictObject({ ...answered, kind: z.literal("add_vintage"), outcome: added, wine: namedWineSchema }),
  z.strictObject({ ...answered, kind: z.literal("link"), outcome: z.enum(["linked", "unchanged"]), packageId: id, wine: pickedWineSchema }),
  z.strictObject({ ...answered, kind: z.literal("unlink"), outcome: z.enum(["unlinked", "unchanged"]), packageId: id }),
  z.strictObject({ ...answered, kind: z.literal("suggest_merge"), outcome: z.enum(["suggested", "unchanged"]), mergeId: id }),
  z.strictObject({ ...answered, kind: z.literal("decide_merge"), outcome: z.enum(["merged", "refused"]), mergeId: id }),
  z.strictObject({ ...answered, kind: z.literal("check_wine"), wineId: wineIdSchema }),
]);
export type WinesResult = z.infer<typeof winesResultSchema>;
/**
 * Whether an answer belongs to a request. A page id proves nothing, because an old one is answered with the page it was merged
 * into. Only `check_wine` and `suggest_merge` refuse an old one.
 */
export function matchesWinesResult({ operationKey, command }: WinesRequest, result: WinesResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if (command.kind === "check_wine") return "wineId" in result && result.wineId === command.wineId;
  if ("packageId" in command) return "packageId" in result && result.packageId === command.packageId;
  if (command.kind === "decide_merge") return "mergeId" in result && result.mergeId === command.mergeId && (result.outcome === "merged") === command.accept;
  const wine = result.kind === "add_vintage" ? result.wine : result.kind === "add_wine" && result.result.outcome !== "choose" ? result.result.wine : null;
  return wine === null || !("vintage" in command) || wine.vintage === command.vintage;
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/wines */

export const FIND_TEXT_MAX = 200;
export const FIND_LIMIT = 20;
export const OWN_LIMIT = 50;
export const CHOICES_LIMIT = 200;

/**
 * How well a found wine fits the words that were typed: those of its names, facts and vintages. Case, accents, apostrophes and
 * the dot of l·l never count, and what stands on either side of an apostrophe or of that dot is also a word by itself:
 * "d'Esempio" is "desempio", "d" and "esempio". ß is ss, œ is oe, æ is ae, ø is o, ł is l and № is no. Any other sign parts two
 * words.
 *   exact  every word is there      close  every word is there, but one or more only nearly, or only its start
 *   part   at least half of them are there
 * The best fit is exact, then close, then part. Then come those with more of the words, and then those with fewer other words
 * in the two names, so that a plain name finds the plain wine first. There, a word with an apostrophe is one word, in whichever
 * form it was typed.
 * A year fits a wine with that vintage, and "NV" one with a non-vintage. How near a word must be is the database's to choose, as
 * long as the tests that share this port pass: one wrong, missing, extra or swapped letter in a word of five or more is always
 * `close`.
 */
export const FITS = { exact: "Every word matches", close: "Close spelling", part: "Some words match" } as const;
export type Fit = keyof typeof FITS;
export const fitSchema = z.enum(["exact", "close", "part"]);

/** Typed, pasted or read off a label: signs that nobody sees go, and line breaks and control characters become spaces. */
export const findTextSchema = z.string().transform((text) => text.replace(/\p{Cf}/gu, "").replace(/[\s\p{Cc}]+/gu, " ").trim())
  .pipe(z.string().min(1).max(FIND_TEXT_MAX).refine((text) => !hasLoneSurrogate(text)));
/** An address holds a year as text. */
const askedYear = z.coerce.number().pipe(year).optional();
const asked = z.string().min(1).max(WINE_TEXT_MAX).refine((text) => !text.includes("\u0000") && !hasLoneSurrogate(text)).optional();

export const winesQuerySchema = z.discriminatedUnion("view", [
  /**
   * With words: pages first, then the catalog entries that no page was made from, each best fit first. Without: pages only.
   * `from` asks for one of the two, and entries need words. Country, region and grape match what a page or an entry says, whole
   * and without regard to case, accents or signs, as `choices` counts them. A sign is a space here, an apostrophe too.
   * `fromYear` and `toYear` match one that has a vintage between them. `oldest` and `newest` go by the first or the last vintage
   * inside those years, then by fit, and put wines without one at the end. What is equal, and `best` without words, is by
   * producer, then name.
   */
  z.strictObject({
    view: z.literal("find"), text: findTextSchema.optional(), from: z.enum(["page", "catalog"]).optional(), style: wineStyleSchema.optional(),
    country: asked, region: asked, grape: asked, fromYear: askedYear, toYear: askedYear, order: z.enum(["best", "oldest", "newest"]).optional(),
    cursor: cursor.optional(),
  }).refine(({ fromYear, toYear }) => fromYear === undefined || toYear === undefined || fromYear <= toYear)
    .refine(({ from, text }) => from !== "catalog" || text !== undefined),
  /** What can be chosen to browse by, over all pages that show. The regions are those of `country` when one is given. */
  z.strictObject({ view: z.literal("choices"), country: asked }),
  z.strictObject({ view: z.literal("wine"), id: wineIdSchema, edition: editionIdSchema.optional() }),
  /**
   * The reader's own wines and those of the restaurants whose stock they may see, while the approval there is in force. With
   * `id`, those linked to that page. With `linked`, those linked to any page that shows, for a copy of their data. (Pages and
   * suggested merges belong to nobody, so a copy leaves them out.) With neither, those that they may link and that have no link
   * yet, or one to a hidden page. With words, only those that fit them, by the rule of `find` over what the owner recorded,
   * best fit first. Then by producer and name.
   */
  z.strictObject({
    view: z.literal("mine"), id: wineIdSchema.optional(), linked: z.literal("yes").optional(), text: findTextSchema.optional(), cursor: cursor.optional(),
  }).refine(({ id: page, linked }) => page === undefined || linked === undefined),
  /**
   * For moderators: the merges that wait, longest first. One they may not decide is left out, and so is one with a hidden page
   * until that page shows again.
   */
  z.strictObject({ view: z.literal("merges"), cursor: cursor.optional() }),
]);
export type WinesQuery = z.infer<typeof winesQuerySchema>;

export const foundWineSchema = z.discriminatedUnion("from", [
  pageRow.extend({ fit: fitSchema.nullable() }),
  /**
   * No page was made from it: a member adds it with `add_wine`. Its wine can still have a page that was typed, or made from the
   * other catalog, so a screen never says that the wine is new.
   */
  z.strictObject({ from: z.literal("catalog"), entry: catalogEntrySchema, ...row, fit: fitSchema }),
]);
export type FoundWine = z.infer<typeof foundWineSchema>;

const fact = { origin: originSchema };
export const wineFactSchema = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("style"), value: wineStyleSchema, ...fact }),
  z.strictObject({ field: z.enum(["country", "region"]), value: stored, ...fact }),
  z.strictObject({ field: z.literal("grapes"), value: z.array(stored).min(1), ...fact }),
]);
export type WineFact = z.infer<typeof wineFactSchema>;

const choices = z.array(z.strictObject({ value: stored, wines: count })).max(CHOICES_LIMIT);
/** One wine of the reader, as its owner recorded it. `wine` is the page and vintage it is linked to, by ids alone. */
const ownWineSchema = z.strictObject({
  ...ownWine, /** The restaurant's name, or null for the reader's own cellar. */ venueName: stored.nullable(),
  producer: stored, name: stored, vintage: vintageSchema.nullable(), volumeMl: count, wine: pickedWineSchema.nullable(),
  /** Whether this reader may link and unlink it. */ canLink: z.boolean(),
});

/**
 * Every read, by the `view` the route takes. Whatever order a list has, what is still equal goes by id last, so that no row is
 * shown twice or left out between two parts of it. In `mine` one package can have a row for each venue, so there the id is the
 * owner, the venue and the package together. For an entry it is the catalog and the entry's id.
 * `find`, `choices` and `wine` are for everyone behind `openConsumerReader`, signed out too, and one function answers all of
 * them alike. `mine` and `merges` are for a signed-in person, behind `openAccountReader`.
 */
export const WINES_VIEWS = {
  /** `catalogs`: those that hold any wine here, so that a screen can say what was searched. Both can be empty on a new machine. */
  find: z.strictObject({ wines: z.array(foundWineSchema).max(FIND_LIMIT), next: cursor.nullable(), catalogs: z.array(z.enum(["xwines", "lwin"])).max(2) }),
  /**
   * The most common first, then by value, except styles, which keep the order of `WINE_STYLES`. Values that differ only in case,
   * accents or signs are one choice, in the words of the page that was added first.
   */
  choices: z.strictObject({
    styles: z.array(z.strictObject({ value: wineStyleSchema, wines: count })), countries: choices, regions: choices, grapes: choices, years: yearsSchema,
  }),
  /**
   * An old id answers the page it was merged into. So when `wineId` isn't the id that was asked for, the screen puts the new
   * one in the address. `editionId` is the vintage that was asked for, as it stands now, or null: none, or not of this wine.
   * A hidden page is WINES_NOT_FOUND, by any of its ids.
   */
  wine: z.strictObject({
    wineId: wineIdSchema, editionId: editionIdSchema.nullable(), producer: stored, name: stored, /** Of the two names. */ ...fact,
    /** False is "not checked yet". */ checked: z.boolean(), /** For `check_wine`. */ factsVersion: factsVersionSchema,
    /** One for each field that is known, in the order of `FACT_FIELDS`. */ facts: z.array(wineFactSchema).max(FACT_FIELDS.length),
    /** From old to new, then non-vintage. */ vintages: z.array(z.strictObject({ editionId: editionIdSchema, vintage: vintageSchema, ...fact })),
  }),
  mine: z.strictObject({ wines: z.array(ownWineSchema).max(OWN_LIMIT), next: cursor.nullable() }),
  merges: z.strictObject({
    merges: z.array(z.strictObject({ mergeId: id, goes: pageRow, stays: pageRow, suggestedAt: at })).max(OWN_LIMIT), next: cursor.nullable(),
  }),
} as const;
export type WinesView = keyof typeof WINES_VIEWS;
export type WinesRead<V extends WinesView> = z.infer<(typeof WINES_VIEWS)[V]>;
/** A read as the route answers it. The database answers `body`. `accountId` is who is signed in, null for a visitor: panels need it. */
export const winesViewAnswerSchema = <V extends WinesView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id.nullable(), view: z.literal(view), body: WINES_VIEWS[view] });

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

/** `refusal` is a code from above, or one that the People or Safety lane names. */
export type WinesAnswer<T> = { ok: true; value: T } | { ok: false; refusal: string };

/** Made for one reader, signed in or a visitor: no method takes an actor. A fault that is not a refusal is thrown. */
export interface WinesPort {
  run(request: WinesRequest): Promise<WinesAnswer<WinesResult>>;
  read<Q extends WinesQuery>(query: Q): Promise<WinesAnswer<WinesRead<Q["view"]>>>;
}

/**
 * THE FUNCTIONS OF THE MIGRATION. `p_command` and `p_query` are what the schemas above give after parsing.
 *
 * To `service_role` alone, and the same for every reader: public_find_wines(p_query jsonb), public_wine_choices(p_country text)
 *   and public_wine_page(p_wine_id uuid, p_edition_id uuid), each answering its view's body. No signed-in twin is needed.
 * To `authenticated`, who is read from the token. Each command takes (p_operation_key uuid, p_command jsonb) and answers its
 *   part of `winesResultSchema`: add_wine_page, add_wine_vintage, link_own_wine, unlink_own_wine, suggest_wine_merge,
 *   decide_wine_merge, check_wine_page. And read_my_wines(p_query jsonb) and read_wine_merges(p_cursor text). An account without
 *   an actor has no wines: an empty list.
 * Internal, for this lane and the others. An id here may be one that was merged since.
 *   wine_now(p_wine_id uuid, p_edition_id uuid) gives `wine_id` and `edition_id` as they stand now, following every merge. No row
 *     when there is no such page, a moderator hid it, or the edition isn't one of its own. A null edition stays null.
 *   wine_ids(p_wine_id uuid) and wine_edition_ids(p_edition_id uuid) answer uuid[]: every id that stands for the same page or
 *     vintage now, itself included. A lane finds what it stored about a wine with them. Hiding a page changes nothing here, so
 *     that people still reach what is their own: whether something may be shown is a question for `wine_now`.
 *   name_wine(p_wine_id uuid, p_edition_id uuid) answers `namedWineSchema`, or null where `wine_now` gives no row.
 *   linked_wine(p_tenant_id uuid, p_release_id uuid) gives the pair of `wine_now` for an owner's wine, or no row.
 *     linked_releases(p_tenant_id uuid, p_wine_id uuid) gives `release_id` and `edition_id` for each of that owner's links to
 *     the page, and no row while it is hidden. Neither asks who is reading: the caller has checked that this person may see
 *     that owner's wines. The links are for every venue of a business. So for a restaurant the caller shows only a release with
 *     an approval in force at a venue whose stock this person may see.
 *   merge_wine_pages(p_goes uuid, p_stays uuid) is the one place where two pages become one. (`merge_wines` is the restaurant's.)
 * Safety's functions learn the kind `wine_page`, which lands switched off. `can_see`: whoever asks, yes when the page itself
 *   stands and shows. A merged one is deleted, so a lane asks `wine_now` first. `could_open`, which a report asks: the same.
 *   `item_facts`, which a report copies: shared, its author is who added the page, its words are the two names and the facts,
 *   one a line, and it is deleted once it was merged into another. `is_party`: who added the page, and
 *   every moderator who checked it, also under an earlier member id: nobody judges a report about their own words or check.
 *
 * `wine_pages.canonical_wine_id` is the plan's pointer. It is set when exactly one canonical row holds the id of the chosen
 *   entry, and else null. Two pages may hold the same one, and no answer shows it. `merge_canonical_wines` learns to move it, as
 *   0100 asks, and a page never goes with a canonical row.
 * LOCKS, after the account: `add_wine` takes one on the two names, a link or an unlink one on the owner and release. Then a
 *   command asks where its pages stand (`wine_now`), locks those pages in order of id, and asks again in a new statement. No
 *   command locks another page while it holds one, or two of them could wait for each other. If the second answer is another
 *   page, or none, `decide_merge`, `suggest_merge` and `check_wine` are WINES_MERGE_GONE for a page that was merged, and all else
 *   is WINES_NOT_FOUND: the person tries again. A page is locked with Safety's `lock_item('wine_page', id)`, which hiding takes
 *   too. So a page can't be hidden between that question and the answer, and a merge and a hide are taken in turn.
 *   `unlink` asks and locks no page: it finds the link by `wine_ids`, which hiding doesn't change.
 *   `decide_merge` takes no lock on the suggestion before its pages. Once it holds them it also reads the suggestion again, and
 *   one that no longer waits is WINES_MERGE_GONE. A no locks the two pages as suggested and asks only that, not `wine_now`.
 * INDEXES: one on the normalized producer, which lane L11 also reads. The catalogs' own hold no region and keep accents, so
 *   finding needs others, as 0144 made for `wines`. One slip can fall below the 0.3 of pg_trgm.
 */
