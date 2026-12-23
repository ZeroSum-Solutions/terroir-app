import { describe, expect, it } from "vitest";
import { HISTORY_FILTER_MAX, historySearchPatterns } from "./history-search";

const patternOf = (typed: string) => { const words = historySearchPatterns(typed); if (words?.length !== 1) throw new Error(`not one word: ${typed}`); return words[0].pattern; };
/** Whether one typed word finds a name. `flags` "iu" is how the database matches; "u" alone proves both cases are spelled out. */
const finds = (typed: string, name: string, flags = "iu") => new RegExp(patternOf(typed), flags).test(name);
const plain = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[Đđ]/g, "d").replace(/[Łł]/g, "l");

describe("search patterns", () => {
  it.each(["Kovačić", "Dűlő", "Żywiec", "Γεροβασιλείου", "Йод", "Đurđević", "Małowinna", "Dvořák", "Țară", "Mureș", "Château", "Šipon", "Ґрунт", "Їжак", "Ẁine", "İzmir", "Weißburgunder"])(
    "finds %s typed exactly, in capitals and without its accents", (name) => {
      for (const typed of [name, name.toLowerCase(), name.normalize("NFD"), plain(name)]) expect(finds(typed, name), typed).toBe(true);
      expect(finds(name, name.toUpperCase())).toBe(true);
    });

  it("finds every accented Latin letter by itself and from its other case, whatever the database does with case", () => {
    const letters = [...Array.from({ length: 0x17f - 0xc0 + 1 }, (_, n) => String.fromCodePoint(0xc0 + n)), "Ș", "ș", "Ț", "ț", "й", "Й", "ί", "Ί", "б", "Б", "Ẽ", "ẽ"];
    for (const letter of letters) {
      expect(finds(letter, letter, "u"), letter).toBe(true);
      for (const other of [letter.toLowerCase(), letter.toUpperCase()]) if ([...other].length === 1 && other > "~") expect(finds(letter, other, "u"), `${letter} ${other}`).toBe(true);
    }
  });

  it("finds every accented letter typed without its accents, or with them put together another way", () => {
    const missed: string[] = [];
    for (const [from, to] of [[0xc0, 0x24f], [0x370, 0x52f], [0x1e00, 0x1fff]]) for (let code = from; code <= to; code += 1) {
      const stored = String.fromCodePoint(code), apart = stored.normalize("NFD");
      if (!/\p{L}/u.test(stored) || [...apart].length < 2 || [...apart][0] === "ſ") continue;
      const bare = [...apart][0];
      for (const typed of [bare, bare.toLowerCase(), bare.toUpperCase(), stored, apart, `${[...apart].slice(0, 2).join("").normalize("NFC")}`]) {
        for (const name of [stored, apart]) if (!finds(typed, `x${name}x`)) missed.push(`${typed} ${name}`);
      }
    }
    expect(missed).toEqual([]);
  });

  it.each([["Nguyen", "Nguyễn"], ["da lat", "Đà Lạt"], ["Bao Dai", "Bảo Đại"], ["hisn", "Ḥiṣn"], ["aegir", "Ǽgir"], ["Ǽgir", "Aegir"], ["Ǽgir", "Ægir"], ["Oland", "Ǿland"], ["Αρχη", "Ἀρχῆ"]])("typing %s finds %s", (typed, name) => {
    for (const stored of [name, name.normalize("NFD")]) {
      for (const { pattern } of historySearchPatterns(typed)!) expect(new RegExp(pattern, "iu").test(stored), pattern).toBe(true);
    }
  });

  it("reads joined letters both ways without losing accented pairs", () => {
    for (const [typed, name] of [["coeur", "Cœur"], ["cœur", "Coeur"], ["moet", "Moët"], ["noe", "Noé"], ["weissburgunder", "Weißburgunder"], ["weißburgunder", "Weissburgunder"], ["CŒUR", "cœur"]]) expect(finds(typed, name), typed).toBe(true);
  });

  it("keeps letters apart and takes everything else literally", () => {
    for (const [typed, name] of [["mas", "Més"], ["pinot", "Pinet"], [".*", "Anything"], ["a.b", "axb"], ["[a]", "a"], ["и", "о"]]) expect(finds(typed, name), typed).toBe(false);
    for (const typed of ["a.(b)|c", "[x]{2}\\", "d’été", "d'ete", "50%"]) expect(finds(typed, typed.replace("d'ete", "d’Été"))).toBe(true);
  });

  it("finds a name stored with its accent marks apart, however it is typed, and never widens a lone mark to everything", () => {
    for (const name of ["Kovačić", "Château", "Йод", "Dvořák"]) for (const typed of [name, name.normalize("NFD"), plain(name), name.toUpperCase()]) expect(finds(typed, name.normalize("NFD")), typed).toBe(true);
    expect(finds("mas", "Més".normalize("NFD"))).toBe(false);
    for (let code = 0x300; code <= 0x36f; code += 1) expect(finds(String.fromCodePoint(code), "Plain wine"), code.toString(16)).toBe(false);
  });

  it("switches a long search to a shorter form instead of refusing it, and refuses only what still does not fit", () => {
    const name = "Domaine Exemple Inventé Synthèse-Fictive Les Imaginaires";
    for (const [typed, target] of [[name, name], ["o".repeat(60), "ő".repeat(60)], ["kovacic ".repeat(7).trim(), "Kovačić"]]) {
      const words = historySearchPatterns(typed)!; expect(words).not.toBeNull();
      for (const { pattern } of words) expect(new RegExp(pattern, "iu").test(target)).toBe(true);
      const size = words.reduce((sum, { pattern }) => sum + 3 * encodeURIComponent(pattern).length, 0); expect(size).toBeLessThan(HISTORY_FILTER_MAX);
    }
    expect(historySearchPatterns("ώ".repeat(60))).toBeNull();
  });
});
