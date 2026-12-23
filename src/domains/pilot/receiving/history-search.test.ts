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

  /** What a search finds in the end: every word in the pattern sent, and in the exact one where the sent one is loose. */
  const holds = (typed: string, name: string) => historySearchPatterns(typed)!.every(({ pattern, exact }) =>
    new RegExp(pattern, "iu").test(name) && (exact === null || new RegExp(exact, "iu").test(name)));

  it("never lets one accented letter stand for another, however long the search is", () => {
    const rest = " Cabernet Sauvignon Grande Réserve Spéciale 2022";
    for (const typed of ["Mas", "Mas Cabernet Sauvignon Grande Reserve Speciale 2022"]) {
      expect(holds(typed, `Mas${rest}`), typed).toBe(true); expect(holds(typed, `Màs${rest}`), typed).toBe(true);
      for (const other of ["Més", "Més".normalize("NFD"), "Mős", "Mæs"]) expect(holds(typed, `${other}${rest}`), `${typed} ${other}`).toBe(false);
    }
    for (const name of ["Nguyễn Chardonnay", "Nguyễn Chardonnay".normalize("NFD"), "NGUYEN CHARDONNAY"]) expect(holds("Nguyen Chardonnay", name), name).toBe(true);
    for (const name of ["Ngảyen Chardonnay", "Nguyễn Chardőnnéy", "Nguyễn Chablis"]) expect(holds("Nguyen Chardonnay", name), name).toBe(false);
  });

  it.each([["Domaine Bao Dai", "Domaine Bảo Đại"], ["Domaine Ǽgir Reserve", "Domaine Ægir Réserve"], ["Domaine Aegir Reserve", "Domaine Ǽgir Réserve"], ["Ελληνικο κρασι Αρχη", "Ελληνικό κρασί Ἀρχῆ"],
    ["Chateau Da Lat Reserve", "Château Đà Lạt Réserve"], ["Domaine Oland Reserve", "Domaine Øland Réserve"], ["Chateau La Mission Haut Brion", "Château La Mission Haut-Brion"], ["Kovacic Pinot Noir", "Kovačić Pinot Noir"],
    ["Weissburgunder Gross Reserve", "Weißburgunder Groß Réserve"], ["Cabernet Sauvignon Reserve", "Cabernet Sauvignon Réserve"]])("finds by several words, sent short: %s", (typed, name) => {
    expect(historySearchPatterns(typed)!.every((word) => word.exact !== null)).toBe(true);
    for (const stored of [name, name.normalize("NFD"), name.toUpperCase()]) for (const asked of [typed, name, name.normalize("NFD")]) expect(holds(asked, stored), `${asked} in ${stored}`).toBe(true);
  });

  it("asks the short way for every letter the exact way finds, whatever the database does with accented capitals", () => {
    const filler = " Cabernet Sauvignon Reserve", missed: string[] = [];
    for (const [from, to] of [[0xc0, 0x24f], [0x370, 0x52f], [0x1e00, 0x1fff]]) for (let code = from; code <= to; code += 1) {
      const letter = String.fromCodePoint(code); if (!/\p{L}/u.test(letter)) continue;
      for (const typed of [letter, [...letter.normalize("NFD")][0]]) {
        const { pattern, exact } = historySearchPatterns(`x${typed}x${filler}`)![0]; expect(exact).not.toBeNull();
        for (const name of [letter, letter.normalize("NFD"), letter.toUpperCase()]) if (new RegExp(exact!, "u").test(`x${name}x`) && !new RegExp(pattern, "u").test(`x${name}x`.replace(/[A-Z]/g, (plainLetter) => plainLetter.toLowerCase()))) missed.push(`${typed} ${name}`);
      }
    }
    expect(missed).toEqual([]);
  });

  it("takes pattern signs as text in a long search too, and stays quick on a name made to slow it down", () => {
    for (const typed of [".* Sauvignon Grande Reserve", "(a+)+$ Sauvignon Grande Reserve", "[^x] Sauvignon Grande Reserve", "a|b Sauvignon Grande Reserve", "\\\\w Sauvignon Grande Reserve"]) {
      expect(historySearchPatterns(typed)![0].exact, typed).not.toBeNull();
      expect(holds(typed, `aaab Sauvignon Grande Réserve`), typed).toBe(false); expect(holds(typed, `${typed} 2022`), typed).toBe(true);
    }
    const exact = new RegExp(historySearchPatterns("o".repeat(60))![0].exact!, "iu"), started = performance.now();
    expect(exact.test(`${"o\u0301".repeat(59)}${"\u0301".repeat(5_000)}x`)).toBe(false); expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("refuses only what does not fit even when sent short", () => {
    for (const typed of ["o".repeat(60), "ώ".repeat(60), "ж".repeat(60), "Domaine Exemple Inventé Synthèse-Fictive Les Imaginaires"]) {
      const words = historySearchPatterns(typed)!; expect(words, typed).not.toBeNull();
      expect(words.reduce((sum, { pattern }) => sum + 3 * encodeURIComponent(pattern).length, 0)).toBeLessThan(HISTORY_FILTER_MAX);
    }
    expect(historySearchPatterns("a b c d e f g hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh")).toBeNull();
  });
});
