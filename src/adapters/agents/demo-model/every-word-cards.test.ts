import { describe, expect, test } from "vitest";
import { id } from "@/domains/agents/tools/fixtures.test-helper";
import { sayTable, type Entity, type Row } from "./said-table.test-helper";

const NEBBIOLO = "Alpha, Nebbiolo, 2019, 750, bottle", CHABLIS = "Beta, Chablis, 2020, 750, bottle", BIN = "Gamma, Bin 389, 2020, 750, bottle";
const TWO_PLACES = [`${NEBBIOLO}, Bar, 6`, `${NEBBIOLO}, Cellar, 6`];
const TWO_YEARS = [`${NEBBIOLO}, Bar, 6`, "Alpha, Nebbiolo, 2020, 750, bottle, Bar, 6"];
const SPRITZ = ["Delta, Spritz, 2020, 250, can, Bar, 6", "Delta, Spritz, 2020, 250, keg, Cellar, 6"];
const TWO_SIZES = [`${CHABLIS}, Bar, 6`, "Beta, Chablis, 2020, 1500, bottle, Bar, 6"];
const TWO_REDS = ["Alpha, B Cuvée Red, 2020, 750, bottle, Bar, 6", "Beta, Plain Red, 2020, 750, bottle, Bar, 6"];
const TWO_ALPHAS = ["Alpha, B Cuvée, 2020, 750, bottle, Bar, 6", "Alpha, Merlot, 2020, 750, bottle, Bar, 6"];
const CUVEES = ["Alpha, Cuvée A, 2020, 750, bottle, Bar, 6", "Alpha, Cuvée B, 2020, 750, bottle, Bar, 6"];
const CRIMES = ["Epsilon, 19 Crimes, 2020, 750, bottle, Bar, 6"], PLAIN = [`${CHABLIS}, Bar, 6`];
const MAGNUM_RED = "Alpha, Magnum Red, 2020, 750, bottle, Bar, 6", RED_MAGNUM = "Beta, Red, 2020, 1500, bottle, Bar, 6";

/** The last word of `text`, matched as it is written. */
const lastWord = (text: string) => new RegExp(text.split(" ").at(-1)!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

/** What was found, the stock, what was said (" > " between messages), and every card there may be with the message that made it. `says` is in the last reply. */
type Case = readonly [found: string, stock: readonly Row[], said: string, card: string | null, says?: RegExp, entity?: Entity];

const CASES: readonly Case[] = [
  // Astra 1, Neon 3.1: "No" is not a yes, and not a new count either.
  ["A1a", TWO_PLACES, "I counted 4 bottles of Nebbiolo > No count 4 bottles in the bar", null],
  ["A1b", TWO_PLACES, "I counted 4 bottles of Nebbiolo > No the bar", null],
  ["A1c", TWO_YEARS, "Receive 6 bottles of Nebbiolo > No receive 6 bottles of the 2019", null],
  ["A1d", TWO_YEARS, "Receive 6 bottles of Nebbiolo > No the 2019", null],
  ["A1e", TWO_PLACES, "I counted 4 bottles of Nebbiolo > 1", `2: count 4 ${NEBBIOLO} @ Bar`],
  ["A1f", TWO_PLACES, "I counted 4 bottles of Nebbiolo > 2", `2: count 4 ${NEBBIOLO} @ Cellar`],
  ["A1g", TWO_YEARS, "Receive 6 bottles of Nebbiolo > 2", "2: receive 6 Alpha, Nebbiolo, 2020, 750, bottle"],
  ["A1h", TWO_YEARS, "Receive 6 bottles of Nebbiolo > Alpha · Nebbiolo · 2020 · 750 ml", "2: receive 6 Alpha, Nebbiolo, 2020, 750, bottle"],
  ["A1i", TWO_PLACES, "I counted 4 bottles of Nebbiolo > 1 > 1", `2: count 4 ${NEBBIOLO} @ Bar`],
  // Astra 2, Neon 3.2: another container than the stock's.
  ["A2a", SPRITZ, "I counted 4 Spritz > 24 bottles in the bar", null],
  ["A2b", SPRITZ, "I counted 4 Spritz > 4 bottles in the bar", null],
  ["A2c", SPRITZ, "I counted 4 Spritz > I counted 4 bottles in the bar", null],
  ["A2d", SPRITZ, "I counted 2 cases of Spritz > 24 > 24 bottles in the bar", null],
  ["A2e", ["Alpha, Nebbiolo, 2019, 750, bottle, Bar, 6", "Alpha, Nebbiolo, 2019, 250, can, Bar, 6"], "Receive 6 Nebbiolo > 6 bottles", null],
  ["A2f", [SPRITZ[0]], "I counted 4 bottles of Spritz", null, /bottles/],
  ["A2g", [SPRITZ[0]], "Receive 4 bottles of Spritz", null, /bottles/],
  ["A2h", [SPRITZ[0]], "I counted 4 cans of Spritz", "1: count 4 Delta, Spritz, 2020, 250, can @ Bar"],
  ["A2i", SPRITZ, "I counted 4 Spritz > 1 > 4 cans", "3: count 4 Delta, Spritz, 2020, 250, can @ Bar"],
  ["A2j", SPRITZ, "I counted 4 Spritz > 1 > 4 bottles", null],
  // Astra 3, Neon 3.4: a first number with no unit always asks how many.
  ["A3a", CRIMES, "I counted 19 Crimes", null, /whole number/],
  ["A3b", CRIMES, "Receive 19 Crimes", null, /whole number/],
  ["A3c", CRIMES, "I counted 19 Crimes > 19", null, /19 bottles/],
  ["A3d", CRIMES, "I counted 19 Crimes > 19 bottles", "2: count 19 Epsilon, 19 Crimes, 2020, 750, bottle @ Bar"],
  ["A3e", CRIMES, "Receive 19 Crimes > 6", "2: receive 6 Epsilon, 19 Crimes, 2020, 750, bottle"],
  ["A3f", PLAIN, "I counted 750 Chablis", null, /whole number/],
  ["A3g", PLAIN, "Receive 750 Chablis", null, /whole number/],
  ["A3h", PLAIN, "I counted 750 Chablis > 750", null],
  ["A3i", PLAIN, "I counted 750 Chablis > 6", `2: count 6 ${CHABLIS} @ Bar`],
  ["A3j", PLAIN, "I counted 2021 Chablis", null],
  ["A3k", PLAIN, "I counted 2021 Chablis > 6", null],
  ["A3l", [`${CHABLIS}, Bar, 300 ml`], "I counted 750 ml bottles of Chablis", null],
  ["A3m", [`${CHABLIS}, Bar, 300 ml`], "I counted 250 ml of Chablis", `1: count 250 ml ${CHABLIS} @ Bar`],
  ["A3n", PLAIN, "I counted 4 Chablis", null, /whole number/],
  ["A3o", PLAIN, "I counted 4 Chablis > 4", `2: count 4 ${CHABLIS} @ Bar`],
  ["A3p", PLAIN, "I counted 4 Chablis > 6 bottles", null, /“4”/],
  ["A3q", PLAIN, "Receive 6 Chablis > 6 bottles", `2: receive 6 ${CHABLIS}`],
  // Astra 4, Neon 3.4: a year where the name has another number.
  ["A4a", [`${BIN}, Bar, 6`], "I counted 4 bottles of Bin 2020", null, /2020/],
  ["A4b", [`${BIN}, Bar, 6`], "Receive 6 bottles of Bin 2020", null, /2020/],
  ["A4c", [`${BIN}, Bar, 6`], "I counted 4 bottles of Bin 389 2020", `1: count 4 ${BIN} @ Bar`],
  ["A4d", [`${BIN}, Bar, 6`], "Receive 6 bottles of 2020 Bin 389", `1: receive 6 ${BIN}`],
  ["A4e", [`${BIN}, Bar, 6`], "I counted 4 bottles of Bin 750", null],
  ["A4f", [`${BIN}, Bar, 6`], "I counted 4 bottles of Bin 2019", null],
  ["A4g", ["Gamma, Bin389, 2020, 750, bottle, Bar, 6"], "I counted 4 bottles of Bin 389", "1: count 4 Gamma, Bin389, 2020, 750, bottle @ Bar"],
  ["A4h", [`${BIN}, Bar, 6`], "Receive 6 bottles of Bin389", `1: receive 6 ${BIN}`],
  // Astra 5 and 6, Neon 3.6: a letter belongs to the word it was said with.
  ["A5a", TWO_REDS, "I counted 4 bottles of Red > A Cuvée", null],
  ["A5b", TWO_REDS, "Receive 4 bottles of Red > A Cuvée", null],
  ["A5c", TWO_ALPHAS, "I counted 6 bottles of Alpha > A Cuvée", null],
  ["A5d", TWO_ALPHAS, "Receive 6 bottles of Alpha > the A Cuvée", null],
  ["A5e", CUVEES, "I counted 4 bottles of A", null, undefined, { kind: "wine", id: id(102) }],
  ["A5f", CUVEES, "I counted 4 bottles of Cuvée A", "1: count 4 Alpha, Cuvée A, 2020, 750, bottle @ Bar", undefined, { kind: "wine", id: id(102) }],
  ["A5g", ["Alpha, B Cuvée Red, 2020, 750, bottle, Bar, 6"], "I counted 4 bottles of A Cuvée", null],
  ["A5h", ["Alpha, B Cuvée Red, 2020, 750, bottle, Bar, 6"], "Receive 4 bottles of A Cuvée", null],
  ["A5i", ["A Mano, Cuvée B, 2020, 750, bottle, Bar, 6"], "I counted 6 bottles of Cuvée A", null],
  ["A5j", ["A Mano, Cuvée B, 2020, 750, bottle, Bar, 6"], "Receive 6 bottles of Cuvée A", null],
  ["A5k", ["Block 2, Cuvée 1, 2020, 750, bottle, Bar, 6"], "Receive 6 bottles of Cuvée 2", null],
  ["A5l", ["Block 2, Cuvée 1, 2020, 750, bottle, Bar, 6"], "I counted 6 bottles of Cuvée 2", null],
  ["A6", CUVEES, "Receive 2 cases of Cuvée B > 750 bottles, Cuvée A", null],
  ["A6b", CUVEES, "Receive 2 cases of Cuvée B > 24", "2: receive 24 Alpha, Cuvée B, 2020, 750, bottle"],
  // Astra 7 and 8: a new message on its own, and a price.
  ["A7a", TWO_SIZES, "Receive 6 bottles of Chablis > it was 750 bottles", null],
  ["A7b", TWO_SIZES, "I counted 6 bottles of Chablis > it was 750 bottles", null],
  ["A7c", TWO_SIZES, "I counted 6 bottles of Chablis > 750 bottles", null],
  ["A8a", TWO_SIZES, "Receive 6 bottles of Chablis > at $750", null],
  ["A8b", TWO_SIZES, "I counted 6 bottles of Chablis > at $750", null],
  // Astra 9: another place with a letter.
  ["A9a", [`${NEBBIOLO}, B Wing, 6`, `${NEBBIOLO}, Cellar, 6`], "I counted 4 bottles of Nebbiolo > in A Wing", null],
  ["A9b", [`${NEBBIOLO}, B Wing, 6`], "I counted 4 bottles of Nebbiolo in A Wing", null],
  ["A9c", [`${NEBBIOLO}, B Wing, 6`, `${NEBBIOLO}, Cellar, 6`], "I counted 4 bottles of Nebbiolo in B Wing", `1: count 4 ${NEBBIOLO} @ B Wing`],
  ["A9d", [`${NEBBIOLO}, Bin 1 Rack 2, 6`], "I counted 4 bottles of Nebbiolo in Bin 2", null],
  // Neon 3.3: "left" that a name may end with.
  ["N3a", ["Zeta, Turn Right, 2020, 750, bottle, Bar, 6", "Zeta, Turn Right, 2020, 750, bottle, Cellar, 6"], "I counted 4 bottles of Turn Left > Turn in the bar", null],
  ["N3b", ["Zeta, Turn Right, 2020, 750, bottle, Bar, 6"], "I counted 4 bottles of Turn Left", null, /Left/],
  // Neon 3.5 and 3.7: numbers that aren't one plain whole number.
  ["N5a", PLAIN, "I counted 1.000 bottles of Chablis", null, /1\.000/],
  ["N5b", PLAIN, "Receive 1.000 bottles of Chablis", null, /1\.000/],
  ["N5c", PLAIN, "Receive 2 cases of Chablis > 1.000", null],
  ["N5d", PLAIN, "I counted 2 cases of Chablis > 1.000", null],
  ["N5e", PLAIN, "Receive 2 cases of Chablis > 10.000", null],
  ["N7a", [`${BIN}, Bar, 6`], "Receive 2 cases of Bin 389 > 0389", null],
  ["N7b", [`${BIN}, Bar, 6`], "I counted 2 cases of Bin 389 > 0389", null],
  ["N7c", [`${BIN}, Bar, 6`], "Receive 2 cases of Bin 389 > 389", null, /389 bottles/],
  ["N7d", [`${BIN}, Bar, 6`], "Receive 0389 bottles of Bin 389", null],
  ["N7e", PLAIN, "I counted 1,000 bottles of Chablis", `1: count 1000 ${CHABLIS} @ Bar`],
  ["N7f", PLAIN, "Receive 1,000 bottles of Chablis", `1: receive 1000 ${CHABLIS}`],
  ["N7g", PLAIN, "Receive -6 bottles of Chablis", null],
  ["N7h", PLAIN, "I counted 6-12 bottles of Chablis", null],
  // Neon 3.8: what a delivery card can't hold, on the first message and after "which one".
  ...["$240", "$20 each", "cost $120", "2 broken", "minus 1", "2026-12-20", "on Dec 20", "not the magnum"].flatMap((extra, at): Case[] => [
    [`N8.${at}a`, PLAIN, `Receive 6 bottles of Chablis, ${extra}`, null, lastWord(extra)],
    [`N8.${at}b`, TWO_SIZES, `Receive 6 bottles of Chablis, ${extra} > Chablis`, null],
    [`N8.${at}c`, PLAIN, `I counted 6 bottles of Chablis, ${extra}`, null, lastWord(extra)],
  ]),
  ["N8.8", PLAIN, "Receive 6 bottles of Chablis last month", null, /last month/],
  ["N8.9", PLAIN, "Receive 6 bottles of Chablis 2 days ago", null, /2 days ago/],
  ["N8.10", PLAIN, "Receive 6 bottles of Chablis ref -", null, /ref/],
  ["N8.11", PLAIN, "Receive 6 bottles of Chablis ref - > Chablis", null],
  ["N8.12", PLAIN, "Receive 6 bottles of Chablis, $240 > Chablis 2020", null],
  // Neon 3.13 and 3.14: a reference is one whole code, and a price is no place.
  ["N13a", PLAIN, "Receive 6 bottles of Chablis, ref 1,234", null, /reference/],
  ["N13b", PLAIN, "Receive 2 cases of Chablis > 12 bottles, ref 1,234", null],
  ["N13c", PLAIN, "Receive 6 bottles of Chablis, ref INV-42", `1: receive 6 ${CHABLIS} ref INV-42`],
  ["N14a", PLAIN, "Receive 6 bottles of Chablis for $120", null, /for \$120|\$120/],
  ["N14b", PLAIN, "Receive 6 bottles of Chablis at $20 each", null, /\$20 each/],
  ["N14c", PLAIN, "Receive 6 bottles of Chablis in the cellar", null, /Venue stock/],
  ["N14d", PLAIN, "Receive 6 bottles of Chablis into venue stock", `1: receive 6 ${CHABLIS}`],
  // Neon 3.16 and 3.17.
  ["N16a", [`${NEBBIOLO}, Bar, 6`, `${NEBBIOLO}, Back Bar, 6`], "I counted 4 bottles of Nebbiolo in Bar", `1: count 4 ${NEBBIOLO} @ Bar`],
  ["N16b", ["Alpha, Nebbiolo, 2019, 1500, bottle, Bar, 6"], "I counted 4 bottles of Nebbiolo in the bar, 1.5 L", "1: count 4 Alpha, Nebbiolo, 2019, 1500, bottle @ Bar"],
  ["N17", ["Gamma, Riesling, 2019, 750, bottle, Bin 389, 6", "Delta, Merlot, 2020, 750, bottle, Bin 389, 6"], "I counted 3 bottles of Bin 389 > Bin 389 2019", null],
  // Neon 2.x: a count and a delivery read the same words alike.
  ["N2a", PLAIN, "I counted 6 bottles of 750 Chablis", `1: count 6 ${CHABLIS} @ Bar`],
  ["N2b", PLAIN, "Receive 6 bottles of 750 Chablis", `1: receive 6 ${CHABLIS}`],
  ["N2c", PLAIN, "I counted 6 bottles of Chablis 750", null, /750/],
  ["N2d", PLAIN, "Receive 6 bottles of Chablis 750", null, /750/],
  ["N2e", PLAIN, "I counted 6 bottles of A", null],
  ["N2f", PLAIN, "Receive 6 bottles of AN", null],
  ["N2g", [MAGNUM_RED], "I counted 6 magnum bottles of Red", null],
  ["N2h", [MAGNUM_RED], "Receive 6 magnum bottles of Red", null],
  ["N2i", [MAGNUM_RED], "I counted 6 magnum of Red", null],
  ["N2j", [MAGNUM_RED], "Receive 6 magnums of Red", null],
  ["N2k", [RED_MAGNUM], "I counted 6 magnums of Red", "1: count 6 Beta, Red, 2020, 1500, bottle @ Bar"],
  ["N2l", [RED_MAGNUM], "Receive 6 magnums of Red", "1: receive 6 Beta, Red, 2020, 1500, bottle"],
  ["N2m", [MAGNUM_RED, RED_MAGNUM], "I counted 6 bottles of Magnum Red", null, /Which one/],
  ["N2n", [MAGNUM_RED, RED_MAGNUM], "Receive 6 bottles of Magnum Red", null, /Which one/],
  ["N2o", [MAGNUM_RED, RED_MAGNUM], "Receive 6 bottles of Magnum Red > Alpha", null],
  ["N2p", ["Alpha, Pinot Noir, 2020, 750, bottle, Bar, 6", "Gamma, Pinotage, 2020, 750, bottle, Bar, 6"], "I counted 6 bottles of Pinot", "1: count 6 Alpha, Pinot Noir, 2020, 750, bottle @ Bar"],
  ["N2q", ["Alpha, Pinot Noir, 2020, 750, bottle, Bar, 6", "Gamma, Pinotage, 2020, 750, bottle, Bar, 6"], "Receive 6 bottles of Pinot", "1: receive 6 Alpha, Pinot Noir, 2020, 750, bottle"],
  ["N2r", ["Gamma, Pinotage, 2020, 750, bottle, Bar, 6"], "Receive 6 bottles of Pinot > yes", null],
  ["N2s", [CUVEES[0], "A Mano, Cuvée B, 2020, 750, bottle, Bar, 6"], "Receive 6 bottles of Cuvée A", "1: receive 6 Alpha, Cuvée A, 2020, 750, bottle"],
  ["N2t", ["Block 1, Cuvée 2, 2020, 750, bottle, Bar, 6", "Block 2, Cuvée 1, 2020, 750, bottle, Bar, 6"], "Receive 6 bottles of Cuvée 2", "1: receive 6 Block 1, Cuvée 2, 2020, 750, bottle"],
  ["N2u", [`${CHABLIS}, Bar, 6`, `${NEBBIOLO}, Bar, 6`], "Receive 6 bottles of Chablis and 4 bottles of Nebbiolo", null],
  ["N2v", [`${CHABLIS}, Bar, 6`, `${NEBBIOLO}, Bar, 6`], "I counted 6 bottles of Chablis and Nebbiolo", null],
  ["AW1", ["Alpha, Open, 2020, 750, bottle, Bar, 6"], "I counted 4 bottles of Open", null],
  // The A of "Cuvée A bottles" is no "a bottle", so it isn't dropped for Cuvée B.
  ["W1", [CUVEES[1]], "I counted 4 Cuvée A bottles", null],
  ["W2", [CUVEES[1]], "I counted 4 Cuvée A bottles > 4 bottles", null],
  ["W3", [CUVEES[1]], "Receive 6 Cuvée A bottles > 6 bottles", null],
  ["W4", CUVEES, "Receive 6 Cuvée A bottles > 6 bottles", "2: receive 6 Alpha, Cuvée A, 2020, 750, bottle"],
  ["W5", PLAIN, "Receive 6 bottles of Chablis from Beta", `1: receive 6 ${CHABLIS}`],
  ["W6", PLAIN, "Receive 6 bottles of Chablis from Alpha", null, /Alpha/],
  // Never rounded, never a name said another way round, and never a vintage that isn't recorded.
  ["W7", ["Beta, Chablis, 2020, 750, bottle, Bar, 450 ml"], "I counted 1.5 ml of Chablis", null],
  ["W8", [MAGNUM_RED], "I counted 4 bottles of Red magnum", null],
  ["W9", [MAGNUM_RED], "Receive 4 bottles of Red magnum", null],
  ["W10", ["Alpha, Nebbiolo 2019, 2020, 750, bottle, Bar, 6"], "I counted 4 bottles of Nebbiolo 2019", null, /2020/],
  ["W11", ["Alpha, Nebbiolo 2019, 2020, 750, bottle, Bar, 6"], "I counted 4 bottles of Nebbiolo 2019 2020", "1: count 4 Alpha, Nebbiolo 2019, 2020, 750, bottle @ Bar"],
  ["W12", ["Alpha, Nebbiolo 2019, 2020, 750, bottle, Bar, 6", "Alpha, Nebbiolo, 2019, 750, bottle, Bar, 6"], "I counted 4 bottles of Nebbiolo 2019", null, /Which one/],
  ["W13", ["Alpha, Nebbiolo 2019, 2020, 750, bottle, Bar, 6", "Alpha, Nebbiolo, 2019, 750, bottle, Bar, 6"], "I counted 4 bottles of Nebbiolo 2019 > 2", "2: count 4 Alpha, Nebbiolo 2019, 2020, 750, bottle @ Bar"],
  ["W14", [`${NEBBIOLO}, Cellar, 6`], "I counted 4 bottles of Nebbiolo in the cellar left", null, /left/],
  ["W15", ["d’Arden, Shiraz, 2020, 750, bottle, Bar, 6"], "I counted 6 bottles of D’Arden’s Shiraz", "1: count 6 d’Arden, Shiraz, 2020, 750, bottle @ Bar"],
  ["W16", ["d’Arden, Shiraz, 2020, 750, bottle, Bar, 6"], "Receive 6 bottles of D'Arden's Shiraz", "1: receive 6 d’Arden, Shiraz, 2020, 750, bottle"],
  ["W17", [`${CHABLIS}, Bar, 6`], "Receive 6 bottles of Chablis ml", null, /ml/],
  ["W18", [MAGNUM_RED], "Receive 6 magnum of Red", null],
  // A reply that is not one of the answers is a message of its own.
  ["R1", TWO_PLACES, "I counted 4 bottles of Nebbiolo > yes", null],
  ["R2", TWO_PLACES, "I counted 4 bottles of Nebbiolo > the first one", null],
  ["R3", TWO_PLACES, "I counted 4 bottles of Nebbiolo > 3", null],
  ["R4", TWO_PLACES, "I counted 4 bottles of Nebbiolo > never mind > 1", null],
];

describe("a card is made only when every word of the message is accounted for", () => {
  test.each(CASES.map((one) => [`${one[0]} “${one[2]}”`, one] as const))("%s", async (_, [, stock, said, card, says, entity]) => {
    const { cards, last } = await sayTable(stock, said.split(" > "), entity);
    expect(cards).toEqual(card === null ? [] : [card]);
    if (says) expect(last).toMatch(says);
  });
});
