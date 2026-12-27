import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  CATALOGS, catalogEntrySchema, CONFIDENCE, FACT_FIELDS, findTextSchema, FITS, GRAPES_MAX, isWinesRefusal, matchesWinesResult, MEMBER_ORIGIN,
  namedWineSchema, NOT_THESE_MAX, typedWineSchema, vintageSchema, WINE_STYLES, WINES_HOURLY_ALLOWANCES, WINES_REFUSALS, WINES_VIEWS,
  winesCommandSchema, winesQuerySchema, winesRequestSchema, winesResultSchema, winesViewAnswerSchema, wineWords, type WinesCommand, type WinesView,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const typed = { producer: "Clos Exemple", name: "Cuvée Modèle", style: null, country: null, region: null, grapes: [] };
const add = { kind: "add_wine", wine: typed, vintage: null, notThese: [] };
const link = { kind: "link", owner: { tenantId: uuid(1), venueId: null }, packageId: uuid(2), wineId: uuid(3) };
/** The version of a page's facts that a moderator read. */
const seen = "a".repeat(64);
const accepts = (command: unknown) => winesCommandSchema.safeParse(command).success;
const asks = (query: unknown) => winesQuerySchema.safeParse(query).success;

describe("naming a wine", () => {
  it("knows a year, a wine without one, and nothing in between", () => {
    for (const vintage of [1800, 2019, 2200, "non_vintage"]) expect(vintageSchema.safeParse(vintage).success, String(vintage)).toBe(true);
    for (const vintage of [1799, 2201, 2019.5, "2019", "unknown", null]) expect(vintageSchema.safeParse(vintage).success, String(vintage)).toBe(false);
  });

  it("says a wine in one line, and leaves out a vintage that nobody knows", () => {
    const wine = { producer: "Clos Exemple", name: "Cuvée Modèle" };
    expect(wineWords({ ...wine, vintage: 2019 })).toBe("Clos Exemple, Cuvée Modèle, 2019");
    expect(wineWords({ ...wine, vintage: "non_vintage" })).toBe("Clos Exemple, Cuvée Modèle, non-vintage");
    expect(wineWords({ ...wine, vintage: null })).toBe("Clos Exemple, Cuvée Modèle");
  });

  it("never says who added the page", () => {
    const wine = { wineId: uuid(3), editionId: null, producer: "Clos Exemple", name: "Cuvée Modèle", vintage: null, style: null };
    expect(namedWineSchema.safeParse(wine).success).toBe(true);
    expect(namedWineSchema.safeParse({ ...wine, addedBy: uuid(1) }).success).toBe(false);
  });
});

describe("commands", () => {
  it("takes every command of the plan", () => {
    for (const command of [
      add, { ...add, wine: { catalog: "lwin", entryId: "1000001" }, vintage: "non_vintage", notThese: [uuid(4)] },
      { kind: "add_vintage", wineId: uuid(3), vintage: 2019 }, link, { ...link, owner: { tenantId: uuid(1), venueId: uuid(5) } },
      { ...link, kind: "unlink" }, { kind: "suggest_merge", wineId: uuid(3), intoId: uuid(4) },
      { kind: "decide_merge", mergeId: uuid(6), accept: false }, { kind: "check_wine", wineId: uuid(3), seen, wrong: ["style", "grapes"] },
    ]) expect(accepts(command), command.kind).toBe(true);
  });

  it("tidies the spaces of typed words, and keeps every letter and accent", () => {
    expect(typedWineSchema.parse({ ...typed, producer: "  Clos \n Exemple ", grapes: [" Grüner  Veltliner "] }))
      .toMatchObject({ producer: "Clos Exemple", grapes: ["Grüner Veltliner"] });
    expect(typedWineSchema.parse({ ...typed, producer: "Κτήμα Παράδειγμα", name: "1801" })).toMatchObject({ producer: "Κτήμα Παράδειγμα", name: "1801" });
  });

  it("refuses words that are empty, too long, only signs, hidden characters or broken text", () => {
    const takes = (change: object) => accepts({ ...add, wine: { ...typed, ...change } });
    for (const words of ["", "  ", "—", "x".repeat(201), "a\u0000b", "a\u202eb", "a\u200bb", "a\ud800b"]) {
      for (const change of [{ producer: words }, { name: words }, { country: words }, { region: words }, { grapes: [words] }]) {
        expect(takes(change), JSON.stringify(change)).toBe(false);
      }
    }
    for (const change of [{ producer: "x".repeat(200) }, { region: "x".repeat(200) }, { country: "x".repeat(100) }, { grapes: ["x".repeat(100)] }]) expect(takes(change)).toBe(true);
    for (const change of [{ country: "x".repeat(101) }, { grapes: ["x".repeat(101)] }]) expect(takes(change)).toBe(false);
  });

  it("ends a list of grapes and of pages that were said no to", () => {
    const grapes = (length: number) => ({ ...add, wine: { ...typed, grapes: Array.from({ length }, (_, n) => `Grape ${n}`) } });
    const no = (length: number) => ({ ...add, notThese: Array.from({ length }, (_, n) => uuid(n)) });
    expect([accepts(grapes(GRAPES_MAX)), accepts(grapes(GRAPES_MAX + 1)), accepts(no(NOT_THESE_MAX)), accepts(no(NOT_THESE_MAX + 1))]).toEqual([true, false, true, false]);
  });

  it("refuses a grape twice, a fact twice, and a style that it doesn't know", () => {
    expect(accepts({ ...add, wine: { ...typed, grapes: ["Tempranillo", "tempranillo"] } })).toBe(false);
    expect(accepts({ kind: "check_wine", wineId: uuid(3), seen, wrong: ["style", "style"] })).toBe(false);
    expect(accepts({ kind: "check_wine", wineId: uuid(3), seen, wrong: ["producer"] })).toBe(false);
    expect(accepts({ ...add, wine: { ...typed, style: "Red" } })).toBe(false);
  });

  it("takes a check only with the version of the facts that was read", () => {
    const check = { kind: "check_wine", wineId: uuid(3), wrong: [] };
    expect([check, { ...check, seen: "" }, { ...check, seen: "A".repeat(64) }, { ...check, seen }].map(accepts)).toEqual([false, false, false, true]);
  });

  it("takes a catalog entry by its id alone, never with facts from the caller", () => {
    expect(catalogEntrySchema.safeParse({ catalog: "xwines", entryId: "100001" }).success).toBe(true);
    for (const entry of [{ catalog: "other", entryId: "1" }, { catalog: "xwines", entryId: "1 or 1" }, { catalog: "xwines", entryId: "" }]) {
      expect(catalogEntrySchema.safeParse(entry).success).toBe(false);
    }
    expect(accepts({ ...add, wine: { catalog: "xwines", entryId: "100001", country: "France" } })).toBe(false);
  });

  it("refuses an extra field, so no caller can say who is acting or how sure a fact is", () => {
    const request = { version: 1, accountId: uuid(1), operationKey: uuid(2), command: add };
    expect(winesRequestSchema.safeParse(request).success).toBe(true);
    expect(winesRequestSchema.safeParse({ ...request, actorId: uuid(3) }).success).toBe(false);
    for (const extra of [{ addedBy: uuid(3) }, { checked: true }, { confidence: "high" }]) {
      expect(accepts({ ...add, ...extra })).toBe(false);
      expect(accepts({ ...add, wine: { ...typed, ...extra } })).toBe(false);
    }
  });
});

describe("every object in and out", () => {
  /** The places in a schema that would let a field through that the port doesn't name. */
  function open(node: unknown, path: string): string[] {
    if (node === null || typeof node !== "object") return [];
    const inside = Object.entries(node).flatMap(([key, value]) => open(value, `${path}.${key}`));
    return "properties" in node && (node as { additionalProperties?: unknown }).additionalProperties !== false ? [path, ...inside] : inside;
  }
  it("is closed, so nothing can say who added, suggested or linked something", () => {
    const views = Object.keys(WINES_VIEWS).map((view) => [view, winesViewAnswerSchema(view as WinesView)] as const);
    const all: (readonly [string, z.ZodType])[] = [["request", winesRequestSchema], ["result", winesResultSchema], ["query", winesQuerySchema], ...views];
    expect(all).toHaveLength(8);
    for (const [name, schema] of all) expect(open(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }), name)).toEqual([]);
  });
});

describe("answers", () => {
  const answered = { version: 1, operationKey: uuid(9), replayed: false } as const;
  const request = (command: unknown) => ({ version: 1 as const, accountId: uuid(1), operationKey: uuid(9), command: command as WinesCommand });
  const wine = { wineId: uuid(3), editionId: uuid(7), producer: "Clos Exemple", name: "Cuvée Modèle", vintage: 2019, style: null } as const;

  it("belongs to the request with the same key, kind, bottle, decision and vintage", () => {
    const linked = winesResultSchema.parse({ ...answered, kind: "link", outcome: "linked", packageId: uuid(2), wine: { wineId: uuid(3), editionId: null } });
    expect(matchesWinesResult(request(link), linked)).toBe(true);
    // The page was merged meanwhile.
    expect(matchesWinesResult(request({ ...link, wineId: uuid(4) }), linked)).toBe(true);
    expect(matchesWinesResult(request({ ...link, packageId: uuid(4) }), linked)).toBe(false);
    expect(matchesWinesResult({ ...request(link), operationKey: uuid(8) }, linked)).toBe(false);
    expect(matchesWinesResult(request({ ...link, kind: "unlink" }), linked)).toBe(false);

    const merged = winesResultSchema.parse({ ...answered, kind: "decide_merge", outcome: "merged", mergeId: uuid(6) });
    expect(matchesWinesResult(request({ kind: "decide_merge", mergeId: uuid(6), accept: true }), merged)).toBe(true);
    expect(matchesWinesResult(request({ kind: "decide_merge", mergeId: uuid(6), accept: false }), merged)).toBe(false);
    expect(matchesWinesResult(request({ kind: "decide_merge", mergeId: uuid(5), accept: true }), merged)).toBe(false);

    for (const [command, answer] of [
      [{ ...add, vintage: 2019 }, { kind: "add_wine", result: { outcome: "added", wine } }],
      [{ kind: "add_vintage", wineId: uuid(3), vintage: 2019 }, { kind: "add_vintage", outcome: "added", wine }],
    ] as const) {
      const result = winesResultSchema.parse({ ...answered, ...answer });
      expect(matchesWinesResult(request(command), result), command.kind).toBe(true);
      expect(matchesWinesResult(request({ ...command, vintage: 2018 }), result), command.kind).toBe(false);
    }
    const checked = winesResultSchema.parse({ ...answered, kind: "check_wine", wineId: uuid(3) });
    expect([uuid(3), uuid(4)].map((wineId) => matchesWinesResult(request({ kind: "check_wine", wineId, seen, wrong: [] }), checked))).toEqual([true, false]);
    const origin = { ...MEMBER_ORIGIN, confidence: "low" };
    const page = { from: "page", wineId: uuid(3), checked: false, origin, producer: "A", name: "B", style: null, country: null, region: null, years: null };
    const choose = winesResultSchema.parse({ ...answered, kind: "add_wine", result: { outcome: "choose", pages: [page] } });
    expect(matchesWinesResult(request({ ...add, vintage: 2019 }), choose)).toBe(true);
  });

  it("never names the wine in the answer to a link, which no one has to be old enough for", () => {
    expect(winesResultSchema.safeParse({ ...answered, kind: "link", outcome: "linked", packageId: uuid(2), wine }).success).toBe(false);
  });

  it("shows every fact with its source, licence and confidence, and never a fact without a value", () => {
    const origin = { ...CATALOGS.xwines, confidence: "medium" };
    const page = { wineId: uuid(3), editionId: null, producer: "Clos Exemple", name: "Cuvée Modèle", origin, checked: false, factsVersion: seen, facts: [] as object[], vintages: [] };
    const fits = (...facts: object[]) => WINES_VIEWS.wine.safeParse({ ...page, facts }).success;
    expect(fits({ field: "style", value: "red", origin }, { field: "country", value: "France", origin }, { field: "grapes", value: ["Gamay"], origin })).toBe(true);
    for (const missing of ["name", "url", "licence", "confidence"]) {
      expect(fits({ field: "country", value: "France", origin: Object.fromEntries(Object.entries(origin).filter(([key]) => key !== missing)) }), missing).toBe(false);
    }
    for (const fact of [{ field: "country", value: null }, { field: "grapes", value: [] }, { field: "style", value: "France" }]) expect(fits({ ...fact, origin })).toBe(false);
    expect(fits({ field: "country", value: "France", origin: { ...origin, url: "javascript:alert(1)" } })).toBe(false);
    const vintage = { editionId: uuid(7), vintage: 2019 };
    const shows = (change: object) => WINES_VIEWS.wine.safeParse({ ...page, ...change }).success;
    expect([shows({ vintages: [{ ...vintage, origin }] }), shows({ vintages: [vintage] }), shows({ origin: undefined })]).toEqual([true, false, false]);
  });

  it("names the account that a read was made for, and null for a visitor", () => {
    const answer = { version: 1, accountId: null, view: "find", body: { wines: [], next: null, catalogs: [] } };
    expect(winesViewAnswerSchema("find").safeParse(answer).success).toBe(true);
    expect(winesViewAnswerSchema("find").safeParse({ ...answer, accountId: uuid(1) }).success).toBe(true);
    expect(winesViewAnswerSchema("choices").safeParse(answer).success).toBe(false);
  });

  it("opens a page with an odd stored name, so one bad row closes nothing", () => {
    const origin = { ...MEMBER_ORIGIN, confidence: "low" };
    const body = { wineId: uuid(3), editionId: null, producer: "a\u001bb", name: " x ", origin, checked: false, factsVersion: seen, facts: [], vintages: [] };
    expect(WINES_VIEWS.wine.safeParse(body).success).toBe(true);
  });
});

describe("queries", () => {
  it("reads words off a label or an address", () => {
    expect(findTextSchema.parse("  Clos\r\nExemple\u0007 2019 ")).toBe("Clos Exemple 2019");
    // Pasted text carries signs that nobody sees: a soft hyphen, a zero-width space and a direction mark.
    expect(findTextSchema.parse("\u200eClos Ex\u00adem\u200bple")).toBe("Clos Exemple");
    expect(findTextSchema.safeParse("\u200b").success).toBe(false);
    for (const text of ["", " \n ", "x".repeat(201), "a\ud800b"]) expect(findTextSchema.safeParse(text).success, JSON.stringify(text)).toBe(false);
    expect(winesQuerySchema.parse({ view: "find", fromYear: "2010", toYear: "2019" })).toEqual({ view: "find", fromYear: 2010, toYear: 2019 });
  });

  it("refuses years the wrong way round, an unknown order and an unknown filter", () => {
    for (const right of [{ fromYear: 2019, toYear: 2019 }, { from: "page" }, { from: "catalog", text: "x" }]) expect(asks({ view: "find", ...right })).toBe(true);
    for (const wrong of [{ fromYear: 2019, toYear: 2018 }, { fromYear: "" }, { fromYear: "old" }, { order: "price" }, { producer: "x" }, { country: "a\u0000" }, { from: "catalog" }, { from: "xwines", text: "x" }]) {
      expect(asks({ view: "find", ...wrong }), JSON.stringify(wrong)).toBe(false);
    }
  });

  it("lets nobody ask for another person's wines", () => {
    for (const right of [{}, { id: uuid(3) }, { linked: "yes" }, { text: "clos" }]) expect(asks({ view: "mine", ...right })).toBe(true);
    expect(asks({ view: "mine", id: uuid(3), linked: "yes" })).toBe(false);
    for (const extra of [{ accountId: uuid(1) }, { tenantId: uuid(1) }, { owner: link.owner }]) expect(asks({ view: "mine", ...extra })).toBe(false);
  });
});

describe("words", () => {
  it("has plain words for every style, confidence and fit", () => {
    for (const text of [...Object.values(WINE_STYLES), ...Object.values(CONFIDENCE), ...Object.values(FITS)]) expect(text).toMatch(/^[A-Z]/);
    expect(FACT_FIELDS).toEqual(["style", "country", "region", "grapes"]);
    expect(WINES_HOURLY_ALLOWANCES).toEqual({ add_wine: 60, add_vintage: 60, suggest_merge: 20 });
  });

  it("says each refusal in plain sentences, with a status and no inside words", () => {
    for (const [code, { status, message }] of Object.entries(WINES_REFUSALS)) {
      expect(message, code).toMatch(/^[A-Z][^_]+\.$/);
      expect(message, code).not.toMatch(/scope|tenant|actor|grant|package|release|canonical|[A-Z]{3}/);
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(500);
    }
    expect([isWinesRefusal("WINES_NOT_FOUND"), isWinesRefusal("toString"), isWinesRefusal("SAFETY_SUSPENDED")]).toEqual([true, false, false]);
  });

  it("gives no reason when a bottle isn't there, so nobody learns whose it is", () => {
    expect(WINES_REFUSALS.WINES_OWN_NOT_FOUND.message).not.toMatch(/else|permission|private|allowed|restaurant/i);
  });
});
