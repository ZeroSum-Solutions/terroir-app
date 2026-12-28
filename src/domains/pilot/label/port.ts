import { z } from "zod";

import { AGE_RULE, NAME_FORBIDDEN } from "@/domains/pilot/people/port";
import { FIND_TEXT_MAX, findTextSchema, foundWineSchema, vintageSchema, WINES_VIEWS } from "@/domains/pilot/wines/port";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { keyOf, LABEL_MATCHES_MAX } from "./rules";

/**
 * Label scan port, lane L7: a photo of one label becomes words, and words become a short list of wines. It is also the request
 * to lane S for the one function that Label needs; that stands at the end.
 *
 * - The two steps are separate. A photo gives words and nothing else. The page puts them in its field, where the person can
 *   correct them, and looks them up exactly as if they had been typed. So whatever a label says, it can only search.
 * - Nothing is chosen for anyone. The answer is a list, also with one wine in it, and every wine in it has a confidence word.
 *   The person taps one, and Wines' own picker takes over from there. It gives a catalog entry its page, and it asks before it
 *   adds a vintage. What a "scan a label" button hands to another lane's screen is said where that button is.
 * - The word comes from `matchWines`, which compares the words with the wine. What a reader thinks of its own work never counts.
 * - This server never writes the photo down: not to a bucket, a table, a log or an error report. It is in memory while the
 *   request runs. What stays is one row for the hourly limit: this person, `read_label`, the time. So nothing here has an
 *   operation key or a receipt. The same photo sent twice is read twice and counts twice.
 * - Somebody who wants to keep the photo adds it to their own item through the Media port, which asks about their rights.
 * - Everyone who may search Wines may look up words, signed out too. Only a signed-in person who may act gets a photo read,
 *   because that costs something each time.
 * - Barcodes come later, with their own request: no catalog we hold has any, so somebody has to be able to add one first.
 */
export { LABEL_MATCHES_MAX, lookupsFor, matchWines, splitVintage, tidyReading } from "./rules";

const version = z.literal(1);
const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/** The row for `write_allowances`: how many photos one person may have read in a rolling hour. Words have no limit here. */
export const LABEL_HOURLY_ALLOWANCE = { read_label: 60 } as const;

/* ---------------------------------------------------------------- A photo: POST /api/pilot/label */

/**
 * The body is a form, as in Media: this as JSON text in `request`, and the file in `photo`. The file is one of Media's
 * `MEDIA_UPLOAD_TYPES` and at most `MEDIA_MAX_BYTES`. `accountId` is the account the page shows. It can only stop the request
 * (ACCOUNT_CHANGED), never choose whose it is.
 * The route asks who is signed in and whether a reader is set up before it reads the body.
 */
export const labelPhotoSchema = z.strictObject({ version, accountId: id });
export type LabelPhoto = z.infer<typeof labelPhotoSchema>;

/** What was read, for the field on the page. Text of a label: shown as text, and never believed. */
export const labelWordsSchema = z.strictObject({
  version, words: z.string().min(1).max(FIND_TEXT_MAX).refine((words) => !NAME_FORBIDDEN.test(words)),
});
export type LabelWords = z.infer<typeof labelWordsSchema>;

/* ---------------------------------------------------------------- Words: GET /api/pilot/label */

/** Without words it only answers who is here and whether photos can be read. */
export const labelQuerySchema = z.strictObject({ words: findTextSchema.optional() });
export type LabelQuery = z.infer<typeof labelQuerySchema>;

/**
 * How sure a match is, and what the page calls it. None of them says that it is certain.
 *   likely    the words name this whole wine, producer included, and nothing that the wine doesn't explain; one a list at most.
 *             Only small words such as "le", "du" or "von" may be missing
 *   possible  at least half of the producer's and the wine's words are there. Also a wine that is named whole, while something
 *             speaks against it: another one has the same names or one more word of the label in them, fits as well or explains
 *             more, another estate is on the label to the letter and its own is not, a word is there more or less often than in
 *             its names, or there are two years and its page doesn't list the vintage
 *   unsure    the search came up with it, and little else speaks for it
 * Beside catalog entries with the same names, the only page that has them stays likely, as long as their styles and countries
 * don't differ: an entry is often the same wine again.
 */
export const MATCH_WORDS = { likely: "Likely", possible: "Possible", unsure: "Not sure" } as const;
export type MatchConfidence = keyof typeof MATCH_WORDS;

export const labelMatchSchema = z.strictObject({
  /** A page, or an entry of a catalog. An entry has no wine id yet: a member who may act adds it with Wines' `add_wine`. */
  wine: foundWineSchema,
  /** Show this and never `wine.fit`, which only says that the words belong to the wine, not that they name it. */
  confidence: z.enum(Object.keys(MATCH_WORDS) as [MatchConfidence, ...MatchConfidence[]]),
  /**
   * The vintage that the words give for this wine. The page may not list it yet. A year in the wine's own name doesn't count.
   * Null when they give none, or more than one.
   */
  vintage: vintageSchema.nullable(),
});
export type LabelMatch = z.infer<typeof labelMatchSchema>;

/**
 * Surest first. `words` are those that were asked, tidied, with the vintage still in them. An empty list is an answer too: the
 * page offers to correct the words or to add the wine. `catalogs` are those that hold any wine here, as Wines says it.
 */
export const labelFoundSchema = z.strictObject({
  words: z.string(), matches: z.array(labelMatchSchema).max(LABEL_MATCHES_MAX), catalogs: WINES_VIEWS.find.shape.catalogs,
}).refine(({ matches }) => new Set(matches.map(({ wine }) => keyOf(wine))).size === matches.length)
  .refine(({ matches }) => matches.filter(({ confidence }) => confidence === "likely").length <= 1);
export type LabelFound = z.infer<typeof labelFoundSchema>;

/**
 * What the route answers. `accountId` is who is signed in, null for a visitor, who can see the list and add nothing. `photos`
 * says that this server has a reader, not that this person may use it. While it is false the page shows no camera.
 */
export const labelViewSchema = z.strictObject({ version, accountId: id.nullable(), photos: z.boolean(), found: labelFoundSchema.nullable() });
export type LabelView = z.infer<typeof labelViewSchema>;

/* ---------------------------------------------------------------- Refusals */

/**
 * The refusals of this port, with the status and the plain message a route answers. Two of `assert_can_act` stand here too,
 * because People's words for them say that nothing was saved, and a photo is only read. Its others keep their own lane's words,
 * and so do Media's: MEDIA_BUSY and any MEDIA_FILE_… except MEDIA_FILE_NEEDED and MEDIA_FILE_CHANGED, which are about an upload.
 * A body that is too large is MEDIA_FILE_TOO_LARGE, and one without a photo MEDIA_FILE_NOT_PHOTO.
 */
export const LABEL_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now, so the photo wasn't read." },
  /** Typing doesn't help here: a lookup needs the age answer too. */
  PEOPLE_AGE_NEEDED: { status: 403, message: `Confirm that you are ${AGE_RULE.minimumAge} or older first.` },
  PEOPLE_CONSENT_NEEDED: { status: 403, message: "Agree to the member terms first, or type the name." },
  LABEL_REQUEST_INVALID: { status: 400, message: `Something in this request isn't right. Type up to ${FIND_TEXT_MAX} letters from the label.` },
  /** The body took too long, or ended early. */
  LABEL_PHOTO_CUT: { status: 408, message: "The photo didn't arrive. Try again, or type the name." },
  LABEL_UNREADABLE: { status: 422, message: "We couldn't read a label in this photo. Try again closer and in better light, or type the name." },
  LABEL_SEVERAL: { status: 422, message: "There is more than one label in this photo. Take a photo of one, or type the name." },
  /** No reader is set up on this server. That is the default: a real one sends photos to another company, and that is the owner's to decide. */
  LABEL_READER_OFF: { status: 503, message: "We can't read photos yet. Type the name on the label instead." },
  LABEL_READER_FAILED: { status: 503, message: "We couldn't read the photo just now. Try again in a moment, or type the name." },
} as const satisfies Record<string, { status: number; message: string }>;
export type LabelRefusalCode = keyof typeof LABEL_REFUSALS;
export function isLabelRefusal(code: string): code is LabelRefusalCode {
  return Object.hasOwn(LABEL_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

/** `refusal` is a code from above, or one that the Media, People, Safety or Wines lane names. */
export type LabelAnswer<T> = { ok: true; value: T } | { ok: false; refusal: string };

/** Made for one reader, signed in or a visitor: no method takes an actor. A fault that is not a refusal is thrown. */
export interface LabelPort {
  /** Whether a reader is set up on this server. */
  readonly photos: boolean;
  /**
   * In this order: signed in, a reader is set up, the request (LABEL_REQUEST_INVALID), its `accountId`, the size (an empty photo
   * is MEDIA_FILE_NOT_PHOTO), `start_label_reading`, the photo written again as Media does, the reader. So a photo counts for the
   * hour once it gets past its size, also when nobody can read it and after MEDIA_BUSY: a page never tries again by itself.
   */
  read(request: LabelPhoto, photo: Uint8Array): Promise<LabelAnswer<LabelWords>>;
  /**
   * Asks Wines' `find` everything in `lookupsFor(words)`, the first page of each, and gives all the wines to `matchWines`. That
   * is enough only because rows that fit equally well come with the fewest other words first: of a big estate's forty wines,
   * the plain one that the label names is not the one left out. A wine that is left out can't speak against a likely one: also
   * one with less than half of the words, such as the white whose page lacks a long place name that the label prints.
   */
  find(words: string): Promise<LabelAnswer<LabelFound>>;
}

/** `text`: the producer, the wine and the vintage as printed, and no other words of the label. `tidyReading` makes it fit the field. */
export const labelReadingSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("read"), text: z.string() }),
  /** `unreadable`: blurred, or no label at all. `several`: the labels of more than one bottle. */
  z.strictObject({ state: z.enum(["unreadable", "several"]) }),
]);
export type LabelReading = z.infer<typeof labelReadingSchema>;
/** How long a reader may take. After that `stop` is given and nobody waits any longer, whether the reader listens to it or not. */
export const LABEL_READER_SECONDS = 20;
/**
 * Reads one photo. It gets the picture as written again, never the file as chosen, which can say where it was taken. It keeps
 * nothing, and one that sends the photo to another company is set up only when that company keeps nothing either.
 * When it throws, takes too long or answers anything else, that is LABEL_READER_FAILED. What is noted about such a fault holds
 * no photo and no words.
 */
export type LabelReader = (photo: Uint8Array, stop: AbortSignal) => Promise<LabelReading>;

/**
 * FOR THE DATABASE, in the `wine_pages` migration or any later one. No table.
 *   start_label_reading() answers nothing. Nobody may call it until the migration that comes with a reader grants it to `authenticated`. The person is read from the verified token; an account
 *     that is turned off gets SETUP_ACTOR_DISABLED. It asks `assert_can_act(actor, 'read_label', null)`, which records the
 *     use. The limit is the row of `LABEL_HOURLY_ALLOWANCE`. It takes no argument, so nothing about a photo can reach the database.
 *
 * FOR THE ADAPTER, before a reader is ever set up: Media's `rewritePhoto` has to be where another lane may import it, with its
 * one count of the photos that are open at a time. A copy would count for itself and double the memory a server needs. Scans and
 * uploads then wait for the same places.
 */
