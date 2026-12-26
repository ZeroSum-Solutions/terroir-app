import { describe, expect, it } from "vitest";

import { FIND_TEXT_MAX, MEMBER_ORIGIN, type FoundWine } from "@/domains/pilot/wines/port";
import { lookupsFor, matchWines, splitVintage, tidyReading } from "./port";

const blank = { fit: "exact", style: null, country: null, region: null, years: null } as const;
const origin = { ...MEMBER_ORIGIN, confidence: "low" } as const;
const wine = (n: number, producer: string, name: string, more: Partial<FoundWine> = {}) => ({
  from: "page", wineId: `7e000000-0000-0000-0000-${String(n).padStart(12, "0")}`, checked: false, origin, ...blank, producer, name, ...more,
} as FoundWine);
const entry = (n: number, producer: string, name: string, more: Partial<FoundWine> = {}) => ({
  from: "catalog", entry: { catalog: "lwin", entryId: String(n) }, ...blank, producer, name, ...more,
} as FoundWine);
const words = (text: string, ...wines: FoundWine[]) => matchWines(text, wines).map(({ confidence }) => confidence);
const names = (text: string, ...wines: FoundWine[]) => matchWines(text, wines).map(({ wine: { producer, name }, confidence }) => [`${producer} / ${name}`, confidence]);

describe("the vintage in the words", () => {
  it.each([
    ["Domaine Fictif 2019", "Domaine Fictif", 2019],
    ["Domaine Fictif 1982", "Domaine Fictif", 1982],
    ["Fictif 2019", "Fictif", 2019],
    ["Domaine Fictif(2019)", "Domaine Fictif", 2019],
    ["2019, Domaine Fictif;2019", "Domaine Fictif", 2019],
    ["(1899) Domaine Fictif", "Domaine Fictif", 1899],
    ["Domaine 'Cuvée d'Or' 2019: Fictif", "Domaine 'Cuvée d'Or' Fictif", 2019],
    ["Domaine Fictif “2019”", "Domaine Fictif", 2019],
    ["Domaine [2019] Fictif", "Domaine Fictif", 2019],
    ["2019er Domaine Fictif", "Domaine Fictif", 2019],
    ["2019ER DOMAINE FICTIF", "DOMAINE FICTIF", 2019],
    ["Domaine Fictif 2019年", "Domaine Fictif", 2019],
    ["Domaine Fictif ２０１９", "Domaine Fictif", 2019],
    ["シャトー・フィクティフ、赤、2019年", "シャトー・フィクティフ 赤", 2019],
    ["Fictif|Brut·（2019）", "Fictif Brut", 2019],
    ["Domaine Fictif NV.", "Domaine Fictif", "non_vintage"],
    ["Domaine Fictif N.V.", "Domaine Fictif", "non_vintage"],
    ["Domaine Fictif n/v", "Domaine Fictif", "non_vintage"],
    ["Domaine Fictif nonvintage", "Domaine Fictif", "non_vintage"],
    ["Domaine Fictif Non-Vintage", "Domaine Fictif", "non_vintage"],
    ["Domaine Fictif, (Non\u2011Vintage), Brut", "Domaine Fictif Brut", "non_vintage"],
    ["Non Vintage Domaine Fictif", "Domaine Fictif", "non_vintage"],
    ["Non - Vintage Domaine Fictif Non-Vintage", "Domaine Fictif", "non_vintage"],
    ["Fictinon Vintage 2019", "Fictinon Vintage", 2019],
    ["Fictif Cuvée S.N.V. 2019", "Fictif Cuvée S.N.V.", 2019],
    ["N.V.S. Fictif 2019", "N.V.S. Fictif", 2019],
  ])("is read in %j", (text, rest, vintage) => {
    expect(splitVintage(text)).toEqual({ text: rest, vintage });
  });

  it.each([
    "Domaine Fictif",
    // Nobody knows which year is meant, or whether the wine is called that.
    "Cuvée 1842 2019", "Fictif NV 2019", "Fictif Brut, Non-Vintage, 2018", "1842", "Le 2019",
    // Not years, and not a word for no vintage.
    "Parcela 389 750 ml 12019", "Fictif 2000ml", "Fictif 1799", "Fictif 2100", "Domaine nsv", "Domaine Env",
  ])("is not read in %j, so all words stay", (text) => {
    expect(splitVintage(text)).toEqual({ text, vintage: null });
  });
});

describe("what is looked up", () => {
  it("is the words without the vintage and as they are, in pages and in catalogs", () => {
    const ask = (...texts: string[]) => texts.flatMap((text) => ["page", "catalog"].map((from) => ({ view: "find", text, from })));
    expect(lookupsFor("Viña Ejemplo 1842")).toEqual(ask("Viña Ejemplo", "Viña Ejemplo 1842"));
    expect(lookupsFor("Domaine Fictif")).toEqual(ask("Domaine Fictif"));
  });
});

describe("what a reader gave", () => {
  it("becomes one line, and nothing when it holds no letter or number", () => {
    expect(tidyReading("  Domaine\r\nFictif\u0000\u0085 2019 ")).toBe("Domaine Fictif 2019");
    expect(tidyReading("葡萄酒")).toBe("葡萄酒");
    expect(tidyReading("1842")).toBe("1842");
    for (const text of ["", " \n", "— * —", "\u0000", "\u3164"]) expect(tidyReading(text)).toBeNull();
  });

  it("loses the marks that nobody can see, but not those that join letters", () => {
    expect(tidyReading("Domaine Fic\u200btif\u007f2019")).toBe("Domaine Fictif 2019");
    expect(tidyReading("\u202eDomaine\u3164 \u00adFictif\u2069")).toBe("Domaine Fictif");
    expect(tidyReading("Domaine Fic\ufefftif")).toBe("Domaine Fictif");
    expect(tidyReading("Domaine\u{e0068} Fic\u034ftif\u180e")).toBe("Domaine Fictif");
    expect(tidyReading("می\u200cخواهم")).toBe("می\u200cخواهم");
  });

  it("has one plain space for every kind of blank, also for letters that show nothing", () => {
    for (const sign of ["\u00a0", "\u3000", "\u2028", "\u0000", "\u007f", "\u115f", "\u1160", "\u2800", "\u3164", "\uffa0", " \u200b "]) {
      expect([escape(sign), tidyReading(`Domaine${sign}Fictif`)]).toEqual([escape(sign), "Domaine Fictif"]);
    }
  });

  it("is cut between words, and always fits a lookup", () => {
    const some = "Fictif ".repeat(28).trim();
    const full = `${some} abcd`;
    expect(full).toHaveLength(FIND_TEXT_MAX);
    for (const [text, line] of [[full, full], [`${full} efgh`, full], [`${full}e`, some], [`${full}e f`, some], ["Fictif ".repeat(60), some]]) {
      expect(tidyReading(text)).toBe(line);
    }
    expect(tidyReading("b".repeat(500))).toBe("b".repeat(FIND_TEXT_MAX));
    // A sign of two units on the edge is not cut in half, and a broken one doesn't travel on.
    for (const text of [`${"a".repeat(FIND_TEXT_MAX - 1)}🍷🍷`, "Fictif \ud83c"]) expect(tidyReading(text)?.isWellFormed()).toBe(true);
  });
});

describe("how sure a match is", () => {
  const terrasses = wine(1, "Domaine Fictif", "Les Terrasses");
  const twin = (more: Partial<FoundWine> = {}) => entry(1, "Domaine Fictif", "Les Terrasses", more);

  it("is likely only when the words and the wine say the same, whatever the case, accents, order and signs", () => {
    for (const [text, producer, name] of [
      ["TERRASSES, domaine fictif 2019", "Domaine Fictif", "Les Terrasses"],
      ["Chateau Invente, Cote Ile", "Château d’Inventé", "Côte de l'Île"],
      ["Chateau d’Exemple Grand'Rue", "Château d'Exemple", "Grand’Rue"],
      ["Beispiel Muller Thurgau", "Beispiel", "Müller-Thurgau"],
      ["Weingut Strasse Francois Pres", "Weingut Straße", "François Près"],
      ["Aeble Coeur Rod Lodz Dolina Isik", "Æble Cœur Rød", "Łodz Đolina Isık"],
      ["Fictif Cuvée № 5", "Fictif™", "Cuvée No 5"],
      ["Celler Fictici Colleccio Vinya Mollo", "Celler Fictici", "Col·lecció Vinya Moŀlo"],
      ["Κτήμα Παράδειγμα", "Κτήμα", "Παράδειγμα"],
      ["Exemple Val Or Ile", "Exemple", "Val-d'Or, l'Île"],
    ]) expect([text, words(text, wine(1, producer, name))]).toEqual([text, ["likely"]]);
    for (const small of "and da de del della des di do dos du et la las le les lo los of the und van von".split(" ")) {
      expect([small, words("Exemple Rouge", wine(1, "Exemple", `${small} Rouge`))]).toEqual([small, ["likely"]]);
    }
  });

  it("is not likely when the words leave out a word of the wine, or have one that it lacks", () => {
    expect(words("Domaine Fictif", terrasses)).toEqual(["possible"]);
    expect(words("Grand Vin 2015", wine(1, "Des Dos", "Grand Vin"))).toEqual(["possible"]);
    expect(words("Domaine Fictif Les Terrasses Blanc", { ...terrasses, fit: "part" })).toEqual(["possible"]);
    expect(words("Domaine Fictif Les Terrasses Loira", { ...terrasses, region: "Loire", fit: "close" })).toEqual(["possible"]);
    for (const letter of ["A", "E", "I", "O", "U", "Y"]) expect([letter, words("Exemple Cuvée", wine(1, "Exemple", `Cuvée ${letter}`))]).toEqual([letter, ["possible"]]);
    expect(words("バラ 赤", wine(1, "パラ", "赤"))).toEqual(["possible"]);
    // Its region explains the word, but it is not the word of its name.
    expect(words("Fictif Toscana", wine(1, "Fictif", "Toscano", { region: "Toscana" }))).toEqual(["possible"]);
    expect(words("Exemple", wine(1, "Exemple", "Le"))).toEqual(["possible"]);
  });

  it("is not sure when less than half of the wine is named, also when every word fits", () => {
    expect(words("Terrasses", terrasses)).toEqual(["unsure"]);
    expect(words("Fictif Terrasses", terrasses)).toEqual(["possible"]);
    expect(words("Domaine Fictif Terrasses", wine(1, "Domaine Fictif", "Terrasses Vieilles Vignes Grand Rouge"))).toEqual(["unsure"]);
    // A word in both names counts once.
    expect(words("Fictif", wine(1, "Château Fictif", "Fictif Rouge"))).toEqual(["unsure"]);
    expect(words("Fictif", wine(1, "Fictif", "Fictif Rouge"))).toEqual(["possible"]);
    expect(words("Vin", wine(1, "—", "Les"))).toEqual(["unsure"]);
  });

  it("forgives one wrong letter in a word of five letters, and none in a number or a short word", () => {
    expect(words("Fjctif Terrases", { ...terrasses, fit: "close" })).toEqual(["possible"]);
    expect(words("Rossa", wine(1, "Exemple", "Rosso", { fit: "close" }))).toEqual(["possible"]);
    expect(words("Κτήμα Παράδεγμα", wine(1, "Κτήμα", "Παράδειγμα Λευκό", { fit: "close" }))).toEqual(["possible"]);
    for (const [text, producer, name] of [["Close", "Clos", "Exemple"], ["Clos", "Close", "Exemple"], ["12018", "Exemple", "12019"], ["Parcela 398", "Exemple Vineyards", "Parcela 389"]]) {
      expect([text, words(text, wine(1, producer, name, { fit: "part" }))]).toEqual([text, ["unsure"]]);
    }
  });

  it("calls none likely when several fit as well, because the words don't say which", () => {
    expect(words("Domaine Fictif Les Terrasses", terrasses, wine(2, "Domaine Fictif", "Terrasses"))).toEqual(["possible", "possible"]);
    expect(words("Domaine Fictif Les Terrasses", twin(), entry(2, "Domaine Fictif", "Les Terrasses"))).toEqual(["possible", "possible"]);
    expect(words("Domaine Fictif Les Terrasses", terrasses, wine(2, "Domaine Fictif", "Les Terrasses"), twin())).toEqual(["possible", "possible", "possible"]);
  });

  it("puts a page before the same wine in a catalog", () => {
    const text = "Domaine Fictif Les Terrasses";
    const red = { ...terrasses, style: "red", country: "France" } as FoundWine;
    for (const [page, other] of [[red, twin()], [red, twin({ style: "red", country: "FRANCE" })], [terrasses, twin({ style: "red" })]]) {
      expect(words(text, page, other)).toEqual(["likely", "possible"]);
    }
    for (const name of ["Les-Terrasses", "Terrasses"]) expect(words(text, red, entry(1, "DOMAINE FICTIF", name))).toEqual(["likely", "possible"]);
    expect(words(text, { ...red, region: "Bordeaux" }, twin({ region: "Pauillac" }))).toEqual(["likely", "possible"]);
    // Only what has all the names can say that there are two.
    expect(words(text, red, entry(1, "Domaine Fictif", "Les Terrasses Blanc", { style: "white" }))).toEqual(["likely", "possible"]);
  });

  it("calls none likely when the lists say that they are two wines", () => {
    const text = "Domaine Fictif Les Terrasses";
    const red = { ...terrasses, style: "red", country: "France" } as FoundWine;
    expect(words(text, red, twin({ style: "white" }))).toEqual(["possible", "possible"]);
    expect(words(text, terrasses, twin({ style: "red" }), entry(2, "Domaine Fictif", "Les Terrasses", { style: "white" }))).toEqual(["possible", "possible", "possible"]);
    expect(words(text, red, twin({ country: "Lebanon" }))).toEqual(["possible", "possible"]);
    // A shorter name fits whole beside a longer one: by a year, by its region, or by the article that the reader missed.
    for (const [label, page, other] of [
      ["Tenuta Immaginaria Cuvée 1842", wine(1, "Tenuta Immaginaria", "Cuvée"), entry(1, "Tenuta Immaginaria", "Cuvée 1842")],
      ["Domaine Fictif Bourgogne Rouge", wine(1, "Domaine Fictif", "Rouge", { region: "Bourgogne" }), entry(1, "Domaine Fictif", "Bourgogne Rouge")],
      ["Château Nulpart Grand Vin", wine(1, "Château du Nulpart", "Grand Vin"), entry(1, "Château Le Nulpart", "Grand Vin")],
      ["Château Nulpart Rouge Grand Vin", wine(1, "Château Nulpart", "Rouge Grand Vin"), entry(1, "Château Nulpart Rouge", "Grand Vin")],
    ] as const) expect([label, words(label, page, other)]).toEqual([label, ["possible", "possible"]]);
    expect(names("Tenuta Immaginaria Cuvée 1842", wine(1, "Tenuta Immaginaria", "Cuvée"), entry(1, "Tenuta Immaginaria", "Cuvée 1842"))[0][0])
      .toBe("Tenuta Immaginaria / Cuvée 1842");
  });

  it("calls none likely when another wine explains more, such as a year that is part of its name", () => {
    expect(names("Viña Ejemplo 1842 Cabernet Sauvignon", wine(1, "Viña Ejemplo", "Cabernet Sauvignon"), entry(1, "Viña Ejemplo", "1842 Parcela Inventada Cabernet Sauvignon")))
      .toEqual([["Viña Ejemplo / 1842 Parcela Inventada Cabernet Sauvignon", "possible"], ["Viña Ejemplo / Cabernet Sauvignon", "possible"]]);
  });

  it("doesn't take the vintage of a non-vintage label for a word of the wine's name", () => {
    const [brut, vintage, reserve] = ["Brut", "Brut Vintage", "Brut Réserve"].map((name, n) => wine(n + 1, "Champagne Fictif", name));
    for (const label of ["Non-Vintage", "non vintage", "Nonvintage", "NV", "N.V.", "n/v"].map((none) => `Champagne Fictif Brut ${none}`)) {
      expect([label, names(label, vintage, reserve).map(([, how]) => how)]).toEqual([label, ["possible", "possible"]]);
      expect([label, names(label, vintage, brut)[0]]).toEqual([label, ["Champagne Fictif / Brut", "likely"]]);
      for (const name of ["Brut NV", "Brut Non-Vintage", "Brut N.V."]) expect([label, words(label, { ...brut, name })]).toEqual([label, ["likely"]]);
      expect([label, words(label, { ...brut, name: "Brut V" })]).toEqual([label, ["possible"]]);
    }
    expect(names("Champagne Fictif Brut Vintage 2012", { ...brut, fit: "part" }, vintage)[0]).toEqual(["Champagne Fictif / Brut Vintage", "likely"]);
  });

  it("calls none likely when an article sets its producer apart from the one on the label, who is listed too", () => {
    const text = "Château Exemple Grand Vin 2015";
    const near = wine(1, "Château L'Exemple", "Grand Vin");
    expect(words(text, near)).toEqual(["likely"]);
    const other = wine(2, "Château Exemple", "Second Vin", { fit: "part" });
    expect(words(text, near, other)).toEqual(["possible", "possible"]);
    expect(words(text, near, { ...other, producer: "Château Exempl" })).toEqual(["likely", "possible"]);
    expect(words("Château L'Exemple Grand Vin 2015", near, other)).toEqual(["likely", "possible"]);
    // The "du" of a place or of another name on the label isn't the one of the estate.
    const place = { region: "Côtes du Fictif" };
    for (const [printed, listed] of [["Château du Nulpart", "Château Nulpart"], ["Château Nulpart", "Château du Nulpart"]]) {
      expect(words(`${printed} Grand Vin Côtes du Fictif 2015`, wine(1, listed, "Grand Vin", place), wine(2, printed, "Second Vin", { ...place, fit: "part" }))).toEqual(["possible", "possible"]);
    }
  });

  it("asks for a word twice when the producer and the wine both have it, unless the wine's name repeats the producer's", () => {
    expect(words("Château Fictif Blanc 2019", wine(1, "Château Fictif Blanc", "Blanc"), wine(2, "Château Fictif Blanc", "Rouge"))).toEqual(["possible", "possible"]);
    expect(words("Château Fictif Blanc, Blanc 2019", wine(1, "Château Fictif Blanc", "Blanc"))).toEqual(["likely"]);
    expect(words("Château Exemple 2019", wine(1, "Château Exemple", "Château Exemple"))).toEqual(["likely"]);
    expect(words("Château Exemple Blanc 2019", wine(1, "Château Exemple", "Château Exemple Blanc"))).toEqual(["likely"]);
  });

  it("doesn't take a word that is there more often than in the wine for nothing, unless a whole name is there again", () => {
    const red = wine(1, "Fictif Blanc", "Réserve", { style: "red" });
    expect(words("Fictif Blanc Réserve Blanc 2019", red)).toEqual(["possible"]);
    expect(words("Fictif Blanc Réserve Blanc Loire 2019", { ...red, region: "Loire" }, wine(2, "Fictif Blanc", "Réserve Blanc", { fit: "part" }))).toEqual(["possible", "possible"]);
    expect(words("Château Fictif Blanc, Blanc 2019", wine(1, "Château Fictif Blanc", "Château Fictif Blanc"))).toEqual(["possible"]);
    expect(words("Domaine Fictif Blanc Réserve Blanc 2019", wine(1, "Domaine Fictif", "Réserve Blanc"))).toEqual(["possible"]);
    for (const text of ["Fictif Blanc Réserve Fictif Blanc", "2019 Fictif Blanc Réserve 2019", "Fictif Blanc Réserve, Fictif Blanc Réserve"]) {
      expect([text, words(text, red)]).toEqual([text, ["likely"]]);
    }
    for (const [text, producer, name, region] of [
      ["Château Exemple Rouge Exemple", "Château Exemple", "Rouge", "Exemple"], ["Château Exemple Rouge Exemple Château Exemple", "Château Exemple", "Rouge", "Exemple"],
      ["Château Exemple Château Exemple Blanc", "Château Exemple", "Château Exemple Blanc", null], ["Exemple Clos Exemple", "Exemple", "Clos Exemple", null],
      ["Exemple Blanc, Exemple Blanc", "Exemple", "Exemple Blanc", null], ["Exemple Blanc, Blanc, Exemple Blanc", "Exemple Blanc", "Blanc", null],
      ["Weingut Nirgends Nirgends-Riesling Weingut Nirgends", "Weingut Nirgends", "Nirgends-Riesling", null], ["Rouge Exemple Château", "Château Exemple", "Rouge", null],
    ] as const) expect([text, words(text, wine(1, producer, name, { region }))]).toEqual([text, ["likely"]]);
  });

  it("calls none likely when another one has the same names, whatever else the label says", () => {
    const red = wine(1, "Quinta Inventada", "Reserva", { style: "red", region: "Douro", country: "Portugal" });
    const white = wine(2, "Quinta Inventada", "Reserva", { style: "white", fit: "part" });
    for (const place of [{}, { region: "Alto Douro" }, { country: "Spain" }]) {
      for (const text of ["Quinta Inventada Reserva Douro 2020", "Quinta Inventada Reserva Tinta Inventada Douro 2020"]) expect(words(text, red, { ...white, ...place })).toEqual(["possible", "possible"]);
    }
    expect(words("Quinta Inventada Reserva Douro 2020", { ...red, name: "Quinta Inventada Reserva" }, white)).toEqual(["possible", "possible"]);
    // The place is in the estate's name too, so the white fits, but has it once.
    const named = "Quinta Inventada do Douro";
    expect(words("Quinta Inventada do Douro Reserva Douro 2020", { ...red, producer: named }, { ...white, producer: named, fit: "exact" })).toEqual(["possible", "possible"]);
    // A second page is another wine, also when it doesn't say how. An entry has to say it.
    expect(words("Quinta Inventada Reserva Douro 2020", red, { ...white, style: null })).toEqual(["possible", "possible"]);
    expect(words("Quinta Inventada Reserva Douro 2020", red, entry(1, "Quinta Inventada", "Reserva", { fit: "part" }))).toEqual(["likely", "possible"]);
    expect(words("Quinta Inventada Reserva Douro 2020", red, entry(1, "Quinta Inventada", "Reserva", { fit: "part", style: "white" }))).toEqual(["possible", "possible"]);
    // Names that say less, or something else, are no reason.
    for (const [text, name, other] of [["Quinta Inventada Reserva Especial Douro", "Reserva Especial", "Reserva"], ["Quinta Inventada Reserva Douro", "Reserva", "Reserva Especial"], ["Quinta Inventada Reserva", "Reserva", "Quinta Inventada"]]) {
      expect([text, words(text, { ...red, name }, { ...white, name: other })]).toEqual([text, ["likely", "possible"]]);
    }
  });

  it("doesn't let an estate stand against the one that is on the label to the letter", () => {
    expect(words("Château du Nulpart Grand Vin 2015", wine(1, "Château du Nulpart", "Grand Vin"), wine(2, "Château Nulpart", "Grand Vin", { fit: "part" }))).toEqual(["likely", "possible"]);
    // Unless that one only has a small word more, which is easily missed, or nobody is there to the letter.
    expect(words("Château Nulpart Grand Vin 2015", wine(1, "Château Nulpart", "Grand Vin"), entry(1, "Château du Nulpart", "Grand Vin"))).toEqual(["possible", "possible"]);
    expect(words("Château Nulpart Grand Vin Bordeaux", wine(1, "Château du Nulpart", "Grand Vin", { region: "Bordeaux" }), wine(2, "Château Le Nulpart", "Grand Vin", { fit: "part" }))).toEqual(["possible", "possible"]);
    // Inside another word it isn't on the label.
    expect(words("Château Lexemple Rouge Nulpart", entry(1, "Rouge Château Lexemple", "Nulpart"), wine(1, "Exemple Rouge", "Blanc", { fit: "part" }))[0]).toBe("likely");
  });

  it("counts a wine that two lookups gave once, with the better fit", () => {
    expect(words("Domaine Fictif Les Terrasses 2019", { ...terrasses, fit: "part" }, terrasses, { ...terrasses, fit: "part" })).toEqual(["likely"]);
    expect(words("Domaine Fictif Les Terrasses", twin(), entry(1, "Domaine Fictif", "Les Terrasses", { entry: { catalog: "xwines", entryId: "1" } } as Partial<FoundWine>)))
      .toEqual(["possible", "possible"]);
  });
});

describe("which five are shown", () => {
  const estates = (name: string) => [1, 2, 3, 4, 5].map((n) => wine(n + 10, `Weingut Nirgends ${n}`, name, { fit: "part" }));

  it("has the surest first, then the one that says most of the words, then the one with least besides them", () => {
    expect(names("Domaine Fictif Les Terrasses",
      wine(1, "Domaine Fictif", "Les Terrasses Vieilles Vignes Rouge"), wine(2, "Domaine Fictif", "Les Terrasses Blanches"),
      wine(3, "Domaine Fictif", "Les Terrasses Rouges"), wine(5, "Fictif", "Les Tours du Lac Noir"), wine(6, "Fictif", "Les Tours du Lac Vert"),
      wine(4, "Domaine Fictif", "Les Terrasses"),
    )).toEqual([
      ["Domaine Fictif / Les Terrasses", "likely"], ["Domaine Fictif / Les Terrasses Blanches", "possible"], ["Domaine Fictif / Les Terrasses Rouges", "possible"],
      ["Domaine Fictif / Les Terrasses Vieilles Vignes Rouge", "possible"], ["Fictif / Les Tours du Lac Noir", "unsure"],
    ]);
    expect(words("Domaine Fictif Les Terrasses", wine(1, "Domaine Fictif", "Les Terrases", { fit: "close" }), entry(1, "Domaine Fictif", "Les Terrasses")))
      .toEqual(["likely", "possible"]);
  });

  it("goes by fit first, then by the estate, and counts the region, the country and a word with one wrong letter", () => {
    const first = (text: string, ...wines: FoundWine[]) => names(text, ...wines)[0][0];
    expect(first("Domaine Fictif Grand Ter", wine(1, "Domaine Fictif", "Grand Rouge", { fit: "part" }), wine(2, "Domaine Fictif", "Grandes Terrasses", { fit: "close" })))
      .toBe("Domaine Fictif / Grandes Terrasses");
    expect(first("Domaine Fictif Terrasses", wine(1, "Domaine Fictif", "Terrases", { fit: "close" }), wine(2, "Domaine Fictif", "Les Terrasses Vieilles Vignes")))
      .toBe("Domaine Fictif / Les Terrasses Vieilles Vignes");
    for (const there of [{ region: "Loire" }, { country: "France" }]) {
      expect(first(`Domaine Fictif Rouge ${Object.values(there)[0]} 75cl`, wine(1, "Domaine Fictif", "Rouge", { fit: "part" }), wine(2, "Domaine Fictif", "Les Terrasses Rouge", { fit: "part", ...there })))
        .toBe("Domaine Fictif / Les Terrasses Rouge");
    }
    expect(first("Weingut Beispeil Riesling Kabinett feinherb 2020", ...estates("Riesling Kabinett"), wine(1, "Weingut Beispiel", "Nirgendsberg Steillage Riesling Kabinett", { fit: "part" })))
      .toBe("Weingut Beispiel / Nirgendsberg Steillage Riesling Kabinett");
    expect(first("Domaine Fictif Terrases 75cl", wine(1, "Domaine Fictif", "Rouge", { fit: "part" }), wine(2, "Domaine Fictif", "Les Terrasses Vieilles Vignes", { fit: "part" })))
      .toBe("Domaine Fictif / Les Terrasses Vieilles Vignes");
    // The words of a vineyard say less than the estate, also with a wrong letter.
    for (const text of ["Domaine Fictif Les Clous du Lac", "Domaine Fictlf Les Clous du Lac"]) {
      expect(first(text, wine(1, "Domaine Autre", "Clous du Lac", { fit: "part" }), wine(2, "Domaine Fictif", "Rouge", { fit: "part" }))).toBe("Domaine Fictif / Rouge");
    }
  });

  it("always has the one that explains the most of the label, also beside an estate that is called like a word in its name", () => {
    const others = ["Inventé Second Vin", "Modèle Second Vin", "Nulpart Réserve", "Nulpart Rosé", "Inventé Grand Vin"].map((name, n) => wine(n + 10, "Château Exemple", name, { fit: "part" }));
    const text = "Château Nulpart Exemple Second Vin 75cl 2019";
    const shown = names(text, ...others, wine(1, "Château Nulpart Baron", "Exemple Second Vin", { fit: "part" }));
    expect(shown).toHaveLength(5);
    expect(shown.map(([name]) => name)).toContain("Château Nulpart Baron / Exemple Second Vin");
    expect(shown.map(([name]) => name)).toContain(names(text, ...others)[0][0]);
    expect(names(text)).toEqual([]);
    // Also when it explains no more than they do. The one that explains least gives way.
    const reds = ["Rouge", "Vieux Rouge", "Rouge Les Clous", "Grand Rouge", "Blanc"].map((name, n) => wine(n + 10, "Domaine Exemple", name, { fit: "part" }));
    const five = names("Domaine Fictif Exemple Rouge 2019", ...reds, wine(1, "Domaine Jean Fictif", "Exemple", { fit: "part" })).map(([name]) => name);
    expect(five).toHaveLength(5);
    expect(five).toContain("Domaine Jean Fictif / Exemple");
    expect(five).not.toContain("Domaine Exemple / Blanc");
    // One of its own kind never gives way to it.
    const whites = [1, 2, 3, 4].map((n) => wine(n, "Domaine Exemple", `Blanc ${n}`, { fit: "part" }));
    const both = names("Domaine Exemple Clos Rouge Fictif", ...whites, wine(5, "Weingut Nirgends", "Clos Rouge Fictif", { fit: "part" }), wine(6, "Weingut Beispiel", "Clos Rouge Fictif", { fit: "part" })).map(([name]) => name);
    expect(both).toEqual(expect.arrayContaining(["Weingut Nirgends / Clos Rouge Fictif", "Weingut Beispiel / Clos Rouge Fictif"]));
    // When all five explain as much, none gives way.
    const dry = ["Trocken", "Feinherb", "Kabinett", "Spätlese", "Sonnenberg Auslese"].map((name, n) => wine(n + 1, "Weingut Beispiel", `Riesling ${name}`));
    const kept = names("Weingut Beispiel Riesling 2020", ...dry, wine(6, "Weingut Nirgends", "Beispiel Riesling Alte Reben Trocken")).map(([name]) => name);
    expect(kept.sort()).toEqual(dry.map(({ producer, name }) => `${producer} / ${name}`).sort());
    // An accent or capitals don't make another estate.
    const same = ["Rouge", "Rosé", "Clairet", "Vieilles Vignes"].map((name, n) => wine(n + 1, "Château Exemple", `Réserve ${name}`));
    const blanc = wine(5, "Château Exemple", "Blanc");
    expect(names("Château Exemple Réserve 2019", ...same, blanc, wine(6, "CHATEAU EXEMPLE", "Réserve Clos Nord", { fit: "close" })).map(([name]) => name)).toContain("Château Exemple / Blanc");
  });

  it("always has the one that the words name whole, also when a grape on the label is in the longer names of others", () => {
    const label = "Domaine Fictif Réserve Cabernet Sauvignon 2019", right = wine(1, "Domaine Fictif", "Réserve");
    const parcels = (name: string, more: Partial<FoundWine> = {}) => [1, 2, 3, 4, 5].map((n) => wine(n + 10, "Domaine Fictif", `${name} ${n}`, more));
    const longer = parcels("Réserve Cabernet Sauvignon Parcelle");
    const shown = [...longer.slice(0, 4).map(({ name }) => `Domaine Fictif / ${name}`), "Domaine Fictif / Réserve"];
    // One word of the label can belong to nobody.
    for (const text of [label, `${label} Numéroté`]) expect([text, names(text, ...longer, right).map(([name]) => name)]).toEqual([text, shown]);
    // Nor does it give way to a wine of another estate.
    const others = [...parcels("Cabernet Sauvignon", { fit: "part" }).slice(1), wine(2, "Domaine Autre", "Réserve Cabernet Sauvignon", { fit: "part" })];
    expect(names(label, ...others, right).map(([name]) => name)).toContain("Domaine Fictif / Réserve");
  });

  it("keeps the wine of the label's own estate before shorter names of others", () => {
    const long = (fit: "exact" | "part") => wine(1, "Weingut Beispiel", "Nirgendsberg Steillage Riesling Kabinett", { fit });
    for (const [label, right] of [["Weingut Beispiel Riesling Kabinett 2020", long("exact")], ["Weingut Beispiel Riesling Kabinett feinherb 2020", long("part")]] as const) {
      expect([label, names(label, ...estates("Riesling Kabinett"), right)[0]]).toEqual([label, ["Weingut Beispiel / Nirgendsberg Steillage Riesling Kabinett", "possible"]]);
    }
    // One word is written another way, and the others share the village and the vineyard.
    const cru = [1, 2, 3, 4, 5].map((n) => wine(n + 10, `Domaine Autre ${n}`, "Exemple-Chambertin 1er Cru Les Clous", { fit: "part" }));
    expect(names("Domaine Fictif Exemple-Chambertin 1er Cru Les Clous 2019", ...cru, entry(1, "Domaine Fictif", "Exemple-Chambertin Premier Cru, Les Clous", { fit: "part" }))[0])
      .toEqual(["Domaine Fictif / Exemple-Chambertin Premier Cru, Les Clous", "possible"]);
    // Every word fits, but they name too little of the wine to be more than unsure. It is still shown.
    expect(names("Weingut Beispiel Riesling", ...estates("Riesling"), wine(1, "Weingut Beispiel", "Nirgendsberg Steillage Alte Reben Riesling Kabinett")).at(-1))
      .toEqual(["Weingut Beispiel / Nirgendsberg Steillage Alte Reben Riesling Kabinett", "unsure"]);
  });
});

describe("the vintage beside each wine", () => {
  it("is never a year in the wine's own name", () => {
    const old = wine(1, "Tenuta Immaginaria", "Cuvée 1842");
    const vintages = (text: string) => matchWines(text, [old, wine(2, "Domaine Fictif", "Les Terrasses", { fit: "part" })]).map(({ vintage }) => vintage);
    expect(vintages("Tenuta Immaginaria Cuvée 1842")).toEqual([null, 1842]);
    expect(vintages("Tenuta Immaginaria Cuvée 1842 2019")).toEqual([2019, null]);
    expect(vintages("Tenuta Immaginaria Cuvée 1842 NV")).toEqual(["non_vintage", null]);
    expect(matchWines("Bodega Ninguna 1842 Rouge", [wine(1, "Bodega Ninguna 1842", "Rouge")])[0].vintage).toBeNull();
    expect(words("Tenuta Immaginaria Cuvée 1842", old)).toEqual(["likely"]);
    expect(words("Tenuta Immaginaria Cuvée 1824", old)).toEqual(["possible"]);
  });
});
