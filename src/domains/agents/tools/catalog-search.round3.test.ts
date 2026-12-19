import { describe, expect, it } from "vitest";

import type { LookupInput } from "./catalog-eval.test-helper";
import { catalogEntry, context, fakePorts } from "./fixtures.test-helper";
import { createReadToolRegistry } from "./index";

/**
 * Round 3 of the review (at b3b9f81) found names a person reads as the same
 * that the word split keeps apart, so the other spelling was no rival and the
 * search answered exact. The fallback round removed exact instead of widening
 * the split: each probe here must answer something other than exact, and
 * list the wine the query names. Spelling breadth (whether the other spelling
 * is listed too) is a search-quality limit, so it is not asserted.
 *
 * Each probe has two wines, `Synthetic Estate` / a and `Example Cellars` / b,
 * each one NV 750 ml bottle unless the probe gives a vintage. Every name is a
 * synthetic or a generic word (a grape, a colour, "vineyard").
 */
type Probe = { finding: string; a: string; b: string; query: string; own: "a" | "b"; fields?: Omit<LookupInput, "query">; vintage?: number };

const INVISIBLE: [string, string][] = [
  ["soft hyphen", "\u00ad"], ["zero-width space", "\u200b"], ["zero-width non-joiner", "\u200c"], ["zero-width joiner", "\u200d"],
  ["word joiner", "\u2060"], ["zero-width no-break space", "\ufeff"], ["variation selector", "\ufe0f"],
];

const PROBES: Probe[] = [
  // B1: lower case, not case fold.
  { finding: "B1 sharp s against ss, with size and NV", a: "Weißburgunder", b: "WEISSBURGUNDER", query: "Weißburgunder", own: "a", fields: { volumeMl: 750, vintage: "NV" } },
  { finding: "B1 ss against sharp s", a: "Weißburgunder", b: "WEISSBURGUNDER", query: "Weissburgunder", own: "b" },
  { finding: "B1 final sigma", a: "Λευκος", b: "Λευκοσ", query: "Λευκος", own: "a" },
  { finding: "B1 final sigma in capitals", a: "Οινος", b: "ΟΙΝΟΣ.ΛΕΥΚΟ", query: "Οινος", own: "a" },
  { finding: "B1 capital sharp s", a: "WEI\u1e9eBURGUNDER", b: "WEISSBURGUNDER", query: "WEI\u1e9eBURGUNDER", own: "a" },
  // B2: invisible characters, letter-class apostrophe and stretch, symbols that fold to letters.
  ...INVISIBLE.map(([name, mark]): Probe => ({ finding: `B2 ${name} inside a word`, a: "Riesling", b: `Ries${mark}ling`, query: "Riesling", own: "a" })),
  { finding: "B2 modifier letter apostrophe", a: "Clos d\u2019Essai", b: "Clos d\u02bcEssai", query: "Clos d'Essai", own: "a" },
  { finding: "B2 Arabic tatweel", a: "\u0643\u0631\u0645", b: "\u0643\u0640\u0631\u0645", query: "\u0643\u0631\u0645", own: "a" },
  { finding: "B2 numero sign", a: "Cuvée N\u00ba1", b: "Cuvée N\u00b01", query: "Cuvee No 1", own: "a" },
  { finding: "B2 trade mark sign", a: "Lot Rouge", b: "Lot\u2122 Rouge", query: "Lot Rouge", own: "a" },
  // B3: a script written without spaces.
  { finding: "B3 unspaced name inside a longer one, NV", a: "甲州", b: "甲州辛口", query: "甲州", own: "a", fields: { vintage: "NV" } },
  { finding: "B3 unspaced name inside a longer one, 2019", a: "甲州", b: "甲州辛口", query: "甲州", own: "a", fields: { vintage: 2019 }, vintage: 2019 },
  // W3: letters written another way, other digits and kana, joined and hyphenated names. The query is the second spelling.
  { finding: "W3 u umlaut as ue", a: "Grüner Veltliner", b: "Gruener Veltliner", query: "Gruener Veltliner", own: "b" },
  { finding: "W3 u umlaut as ue, one word", a: "Gewürztraminer", b: "Gewuerztraminer", query: "Gewuerztraminer", own: "b" },
  { finding: "W3 oe ligature", a: "Cœur de Lot", b: "Coeur de Lot", query: "Coeur de Lot", own: "b" },
  { finding: "W3 ae ligature", a: "Lot Æther", b: "Lot Aether", query: "Lot Aether", own: "b" },
  { finding: "W3 o with stroke", a: "Lot Øst", b: "Lot Ost", query: "Lot Ost", own: "b" },
  { finding: "W3 l with stroke and ogonek", a: "Lot Łąka", b: "Lot Laka", query: "Lot Laka", own: "b" },
  { finding: "W3 Cyrillic yo", a: "Шато Бёлый", b: "Шато Белый", query: "Шато Белый", own: "b" },
  { finding: "W3 Greek tonos in capitals", a: "Αμπέλι", b: "ΑΜΠΕΛΙ", query: "ΑΜΠΕΛΙ", own: "b" },
  { finding: "W3 dotless i", a: "Lot Kırmızı", b: "LOT KIRMIZI", query: "LOT KIRMIZI", own: "b" },
  { finding: "W3 Arabic-Indic digit", a: "Lot 1", b: "Lot \u0661", query: "Lot \u0661", own: "b" },
  { finding: "W3 hiragana and katakana", a: "こうしゅう", b: "コウシュウ", query: "コウシュウ", own: "b" },
  { finding: "W3 joined name", a: "Clos Exemple", b: "ClosExemple", query: "ClosExemple", own: "b" },
  { finding: "W3 hyphenated name", a: "Spätburgunder", b: "Spät-Burgunder", query: "Spät-Burgunder", own: "b" },
  { finding: "W3 demonstration, abbreviation", a: "Saint Lot", b: "St Lot", query: "St Lot", own: "b" },
  { finding: "W3 demonstration, Cyrillic look-alike letter", a: "Clos Exemple", b: "Clos Ex\u0435mple", query: "Clos Ex\u0435mple", own: "b" },
  { finding: "W3 demonstration, leading zero", a: "Cuvée No 1", b: "Cuvée No 01", query: "Cuvée No 01", own: "b" },
];

const pair = (probe: Probe) => {
  const vintage = probe.vintage === undefined ? { vintageKind: "non_vintage" as const, vintageYear: null } : { vintageKind: "year" as const, vintageYear: probe.vintage };
  return {
    a: catalogEntry(61, { producerName: "Synthetic Estate", wineName: probe.a, volumeMl: 750, packageKind: "bottle", ...vintage }),
    b: catalogEntry(62, { producerName: "Example Cellars", wineName: probe.b, volumeMl: 750, packageKind: "bottle", ...vintage }),
  };
};

describe("catalog_search: round 3 probes are candidates, never exact", () => {
  it("has every probe the round-3 review listed: B1 5, B2 11, B3 2, W3 13 and 3 demonstrations", () => {
    const count = (prefix: string) => PROBES.filter((probe) => probe.finding.startsWith(prefix)).length;
    expect([count("B1"), count("B2"), count("B3"), count("W3 demonstration"), count("W3") - count("W3 demonstration")]).toEqual([5, 11, 2, 3, 13]);
    expect(new Set(PROBES.map((probe) => probe.finding)).size).toBe(PROBES.length);
  });

  it.each(PROBES)("$finding: \"$query\" is not exact and lists its own wine", async (probe) => {
    const rows = pair(probe);
    const registry = createReadToolRegistry(fakePorts({ catalog: [rows.a, rows.b] }).ports);
    const result = await registry.run(context(), "catalog_search", { query: probe.query, ...probe.fields });
    const data = result.data as { match: string; wines: { approvalId: string }[] };
    expect(data.match).not.toBe("exact");
    expect(data.wines.map((row) => row.approvalId)).toContain(rows[probe.own].approvalId);
  });
});
