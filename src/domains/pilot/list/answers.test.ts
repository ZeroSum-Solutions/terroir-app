import { describe, expect, it } from "vitest";
import type { SavedPrices, SetPricesRequest } from "@/domains/pilot/pricing/contract";
import { canonicalIdentityOf } from "@/domains/pilot/receiving/lookup";
import { changeAnswered, pricesAnswered, sameWine } from "./answers";
import { listChangeAnswerSchema, type ListChange, type ListChangeAnswer, type ListedWine } from "./contract";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const who = { accountId: id(90), businessId: id(1), venueId: id(2) };
const wine: ListedWine = { packageId: id(101), producer: "Domaine Test", wine: "Rouge", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750 };
const typed = { producer: "Domaine Test", wine: "Rouge", vintageKind: "year" as const, vintageYear: 2020, volumeMl: 750 };

describe("the same wine", () => {
  it("ignores capitals and spaces, and nothing else", () => {
    expect(sameWine({ ...typed, producer: "  domaine   TEST ", wine: "ROUGE" }, wine)).toBe(true);
    for (const other of [{ wine: "Rosé" }, { vintageYear: 2021 }, { volumeMl: 375 }, { vintageKind: "unknown" as const, vintageYear: undefined }]) expect(sameWine({ ...typed, ...other }, wine)).toBe(false);
    expect(sameWine(typed, { ...wine, packageKind: "keg" })).toBe(false);
  });

  it("takes every kind of white space for one space, and none at the ends", () => {
    for (const space of ["\t", "\n", "\u0085", "\u00a0", "\u1680", "\u2003", "\u2028", "\u202f", "\u205f", "\u3000", "\ufeff"]) {
      expect(sameWine(typed, { ...wine, producer: `${space}Domaine ${space}Test`, wine: `Rouge${space}` }), escape(space)).toBe(true);
    }
    expect(sameWine(typed, { ...wine, producer: "DomaineTest" })).toBe(false);
  });

  it("reads both ways to store an accent as one name, and another accent as another", () => {
    const accented = { producer: "Ch\u00e2teau Test", wine: "Cuv\u00e9e" }, taken = { producer: "Cha\u0302teau Test", wine: "Cuve\u0301e" };
    expect(sameWine({ ...typed, ...taken }, { ...wine, ...accented })).toBe(true);
    expect(sameWine({ ...typed, ...accented }, { ...wine, ...taken })).toBe(true);
    expect(sameWine({ ...typed, ...accented, wine: "Cuvee" }, { ...wine, ...accented })).toBe(false);
  });
});

// 0185 refuses a correction that Receiving could not tell from another bottle. Its rule is written again in SQL
// (list_internal.bottle_key): wine_list_guards.test.sql expects these same answers.
describe("a bottle as Receiving reads it", () => {
  it.each([["Domaine d’Été", "Cuvée \"No1\"", "year", 2020, "domaine d ete cuvee no 1 2020 750 ml"], [" A&B ", "3B1", "non_vintage", null, "a b 3 b 1 nv 750 ml"], ["X", "Y", "unknown", null, "x y unknown 750 ml"],
    ["Viña 1ª", "Nº2－（Tinto）★🍷€", "year", 2020, "vina 1 n 2 tinto 2020 750 ml"]] as const)(
    "%s %s", (producerName, wineName, vintageKind, vintageYear, answer) => {
      expect(canonicalIdentityOf({ producerName, wineName, vintageKind, vintageYear, volumeMl: 750 } as Parameters<typeof canonicalIdentityOf>[0])).toBe(answer);
    });
});

describe("an answer to a list change", () => {
  const remove: ListChange = { action: "remove", requestKey: id(9), ...who, approvalId: id(201) };
  const removed: ListChangeAnswer = { version: 1, kind: "remove", ...who, approvalId: id(201), wine, replayed: false };

  it("counts only when it is about this change, wine, venue and person", () => {
    expect(changeAnswered(remove, id(101), removed)).toBe(true);
    for (const wrong of [{ approvalId: id(202) }, { accountId: id(91) }, { businessId: id(3) }, { venueId: id(4) }, { wine: { ...wine, packageId: id(102) } }, { kind: "put_back" as const }]) {
      expect(changeAnswered(remove, id(101), { ...removed, ...wrong } as ListChangeAnswer)).toBe(false);
    }
    expect(changeAnswered({ ...remove, action: "put_back" }, id(101), removed)).toBe(false);
  });

  it("asks a wine put back for a new approval", () => {
    const back: ListChange = { ...remove, action: "put_back" };
    expect(changeAnswered(back, id(101), { ...removed, kind: "put_back", approvalId: id(202) })).toBe(true);
    expect(changeAnswered(back, id(101), { ...removed, kind: "put_back" })).toBe(false);
  });

  it("takes a replacement only as a new wine that was added, for the corrected wine", () => {
    const rose = { ...typed, wine: "Rosé" };
    const replace = (target: Extract<ListChange, { action: "replace" }>["target"]): ListChange => ({ action: "replace", requestKey: id(9), ...who, approvalId: id(201), wine: rose, target });
    const answer = (more: object) => ({ version: 1, kind: "replace", ...who, approvalId: id(202), wine: { ...wine, packageId: id(102), wine: "Rosé" }, replaced: wine, outcome: "added", replayed: false, ...more }) as ListChangeAnswer;
    expect(changeAnswered(replace({ state: "new" }), id(101), answer({}))).toBe(true);
    for (const outcome of ["already_listed", "listed_again"]) expect(changeAnswered(replace({ state: "new" }), id(101), answer({ outcome }))).toBe(false);
    for (const state of ["listed", "removed"] as const) expect(changeAnswered(replace({ state, approvalId: id(202) }), id(101), answer({}))).toBe(false);
    expect(changeAnswered(replace({ state: "new" }), id(101), answer({ wine }))).toBe(false);
    expect(changeAnswered(replace({ state: "new" }), id(105), answer({}))).toBe(false);
    expect(listChangeAnswerSchema.safeParse(answer({})).success).toBe(true);
    expect(listChangeAnswerSchema.safeParse(answer({ outcome: "already_listed" })).success).toBe(false);
  });
});

describe("an answer to a price save", () => {
  const line = { approvalId: id(201), serving: "bottle" as const, pourMl: null, expectedPriceId: id(301), expectedCurrentPriceId: id(301), amountMinor: "5250", taxBasis: "before_tax" as const, startsAt: null };
  const request: SetPricesRequest = { requestKey: id(9), ...who, currency: "USD", timeZone: null, lines: [line, { ...line, approvalId: id(202), serving: "glass", pourMl: 150, expectedPriceId: null, expectedCurrentPriceId: null }] };
  const first = { packageId: id(101), serving: "bottle" as const, pourMl: null, priceId: id(401), outcome: "saved" as const };
  const second = { packageId: id(102), serving: "glass" as const, pourMl: 150, priceId: id(402), outcome: "saved" as const };
  const answer = (lines: SavedPrices["lines"], more = {}): SavedPrices => ({ version: 1, kind: "set_prices", ...who, currency: "USD", replayed: false, lines, ...more });
  const packages = [id(101), id(102)];

  it("counts only when every line is answered, in order", () => {
    expect(pricesAnswered(request, packages, answer([first, second]))).toBe(true);
    for (const lines of [[], [first], [first, first], [second, first], [first, second, second], [first, { ...second, pourMl: 125 }], [{ ...first, packageId: id(105) }, second]]) {
      expect(pricesAnswered(request, packages, answer(lines))).toBe(false);
    }
    for (const more of [{ currency: "EUR" }, { venueId: id(4) }, { accountId: id(91) }]) expect(pricesAnswered(request, packages, answer([first, second], more))).toBe(false);
  });

  it("takes a saved line only with a new price, and an unchanged one only with the price that was named", () => {
    expect(pricesAnswered(request, packages, answer([{ ...first, priceId: id(301) }, second]))).toBe(false);
    expect(pricesAnswered(request, packages, answer([{ ...first, priceId: id(301), outcome: "unchanged" }, second]))).toBe(true);
    expect(pricesAnswered(request, packages, answer([{ ...first, priceId: id(302), outcome: "unchanged" }, second]))).toBe(false);
  });
});
