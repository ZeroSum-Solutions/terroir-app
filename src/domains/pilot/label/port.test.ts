import { describe, expect, it } from "vitest";

import { FIND_TEXT_MAX, MEMBER_ORIGIN, type FoundWine } from "@/domains/pilot/wines/port";
import {
  isLabelRefusal, labelViewSchema, labelFoundSchema, labelPhotoSchema, labelQuerySchema, labelWordsSchema, LABEL_MATCHES_MAX,
  LABEL_REFUSALS, MATCH_WORDS, type LabelMatch,
} from "./port";

const ANN = "a0000000-0000-0000-0000-000000000001";
const letters = (count: number) => "a".repeat(count);

describe("what a person sends", () => {
  it("takes words, tidied, or none, and nothing else", () => {
    expect(labelQuerySchema.parse({ words: "  Domaine\nFictif " })).toEqual({ words: "Domaine Fictif" });
    expect(labelQuerySchema.parse({})).toEqual({});
    expect(labelQuerySchema.safeParse({ words: letters(FIND_TEXT_MAX) }).success).toBe(true);
    for (const query of [{ words: "" }, { words: " " }, { words: letters(FIND_TEXT_MAX + 1) }, { words: "A \ud83c" }, { words: "Fictif", accountId: ANN }]) {
      expect(labelQuerySchema.safeParse(query).success).toBe(false);
    }
  });

  it("says beside a photo which account the page shows, and nothing about the photo", () => {
    expect(labelPhotoSchema.safeParse({ version: 1, accountId: ANN }).success).toBe(true);
    for (const request of [{ version: 1 }, { version: 1, accountId: null }, { version: 2, accountId: ANN }, { version: 1, accountId: ANN, fileName: "IMG_1.jpg" }]) {
      expect(labelPhotoSchema.safeParse(request).success).toBe(false);
    }
    for (const accountId of ["ann", ANN.toUpperCase(), `${ANN}0`, `0${ANN}`]) expect(labelPhotoSchema.safeParse({ version: 1, accountId }).success).toBe(false);
  });
});

describe("what a person gets", () => {
  const named = { fit: "exact", producer: "Domaine Fictif", name: "Les Terrasses", style: "red", country: "France", region: "Loire", years: null } as const;
  const page = (n: number): FoundWine =>
    ({ from: "page", wineId: `7e000000-0000-0000-0000-00000000000${n}`, checked: false, origin: { ...MEMBER_ORIGIN, confidence: "low" }, ...named });
  const entry = (catalog: "lwin" | "xwines", n: number): FoundWine => ({ from: "catalog", entry: { catalog, entryId: `100000${n}` }, ...named });
  const match = (wine: number | FoundWine, change: object = {}) =>
    ({ wine: typeof wine === "number" ? page(wine) : wine, confidence: "possible", vintage: 2019, ...change }) as LabelMatch;
  const list = (matches: object[], change: object = {}) => ({ words: "Fictif", catalogs: ["lwin"], matches, ...change });
  const found = (...sent: Parameters<typeof list>) => labelFoundSchema.safeParse(list(...sent)).success;

  it("gives every wine in the list a confidence word", () => {
    expect(found([match(0)])).toBe(true);
    expect(found([])).toBe(true);
    for (const confidence of [undefined, "certain", 0.9]) expect(found([match(0, { confidence })])).toBe(false);
    expect(Object.values(MATCH_WORDS)).toEqual(["Likely", "Possible", "Not sure"]);
  });

  it("takes a wine only as Wines gives it, and no other words about it", () => {
    for (const change of [{ wine: { name: "Fictif" } }, { wine: undefined }, { vintage: undefined }, { vintage: "2019" }, { vintage: 12019 }, { vintage: 2019.5 }, { share: 1 }]) {
      expect(found([match(0, change)])).toBe(false);
    }
    expect(found([match(0, { vintage: null })])).toBe(true);
    for (const change of [{ words: undefined }, { catalogs: undefined }, { catalogs: ["other"] }, { next: null }]) expect(found([], change)).toBe(false);
  });

  it("refuses two likely wines, the same wine twice and a long list", () => {
    expect(found([match(0, { confidence: "likely" }), match(1)])).toBe(true);
    expect(found([match(0, { confidence: "likely" }), match(1, { confidence: "likely" })])).toBe(false);
    expect(found([match(0), match(0)])).toBe(false);
    expect(found([match(entry("lwin", 1)), match(entry("lwin", 1))])).toBe(false);
    expect(found([match(entry("lwin", 1)), match(entry("lwin", 2)), match(entry("xwines", 1))])).toBe(true);
    expect(LABEL_MATCHES_MAX).toBe(5);
    expect(found([0, 1, 2, 3, 4].map((n) => match(n)))).toBe(true);
    expect(found([0, 1, 2, 3, 4, 5].map((n) => match(n)))).toBe(false);
  });

  it("says who is here and whether photos can be read, with a list or without one", () => {
    const answer = { version: 1, accountId: null, photos: false, found: null };
    for (const change of [{}, { accountId: ANN, photos: true, found: list([match(0)]) }]) {
      expect(labelViewSchema.safeParse({ ...answer, ...change }).success).toBe(true);
    }
    for (const change of [{ version: 2 }, { accountId: undefined }, { accountId: "ann" }, { photos: undefined }, { found: undefined }, { matches: [] }]) {
      expect(labelViewSchema.safeParse({ ...answer, ...change }).success).toBe(false);
    }
  });

  it("gives only words for a photo: no picture, no file name, no id to find it by", () => {
    const words = (text: string, more = {}) => labelWordsSchema.safeParse({ version: 1, words: text, ...more }).success;
    for (const more of [{ mediaId: "x" }, { photo: "x" }, { fileName: "IMG_1.jpg" }, { confidence: 0.9 }, { version: 2 }]) expect(words("Fictif", more)).toBe(false);
    expect([1, FIND_TEXT_MAX].map((count) => words(letters(count)))).toEqual([true, true]);
    expect(["", letters(FIND_TEXT_MAX + 1), "Fic\u200btif", "\u202eFictif"].map((text) => words(text))).toEqual([false, false, false, false]);
  });
});

describe("refusals", () => {
  it("are these, with these statuses", () => {
    expect(Object.fromEntries(Object.entries(LABEL_REFUSALS).map(([code, { status }]) => [code, status]))).toEqual({
      SETUP_AUTH_REQUIRED: 401, SETUP_ACTOR_DISABLED: 403, ACCOUNT_CHANGED: 409, PEOPLE_AGE_NEEDED: 403, PEOPLE_CONSENT_NEEDED: 403,
      LABEL_REQUEST_INVALID: 400, LABEL_PHOTO_CUT: 408, LABEL_UNREADABLE: 422, LABEL_SEVERAL: 422, LABEL_READER_OFF: 503, LABEL_READER_FAILED: 503,
    });
    for (const code of ["toString", "MEDIA_BUSY", "SAFETY_SLOW_DOWN"]) expect(isLabelRefusal(code)).toBe(false);
    expect(isLabelRefusal("LABEL_UNREADABLE")).toBe(true);
  });

  it("say in plain words what happened, never that nothing was saved, and offer typing where that helps", () => {
    for (const [code, { message }] of Object.entries(LABEL_REFUSALS)) {
      expect(message).toMatch(/^[A-Z][^_]+\.$/);
      expect(message).not.toMatch(/saved/i);
      if (/UNREADABLE|SEVERAL|READER|CUT|CONSENT/.test(code)) expect(message).toMatch(/type the name/i);
    }
    expect(LABEL_REFUSALS.LABEL_REQUEST_INVALID.message).toContain(`up to ${FIND_TEXT_MAX} letters`);
    expect(LABEL_REFUSALS.PEOPLE_AGE_NEEDED.message).not.toMatch(/type/i);
  });
});
