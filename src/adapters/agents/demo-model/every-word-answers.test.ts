import { describe, expect, test } from "vitest";
import { sayShort, sayTable, type Entity, type Row } from "./said-table.test-helper";
import { id } from "@/domains/agents/tools/fixtures.test-helper";

const A = "Alpha, Cuvée A, 2020, 750, bottle, Cellar, 2", MANO = "A Mano, Cuvée B, 2020, 750, bottle, Bar, 9", B = "Alpha, B Cuvée, 2020, 750, bottle, Bar, 9";
const BIN = "Gamma, Bin 389, 2020, 750, bottle, Bar, 9", RIGHT = "Zeta, Turn Right, 2020, 750, bottle, Bar, 9";
const MAGNUM_RED = "Alpha, Magnum Red, 2020, 750, bottle, Bar, 9", RED = "Beta, Red, 2020, 1500, bottle, Bar, 2";
const CHABLIS = "Beta, Chablis, 2020, 750, bottle, Bar, 9", BIG = "Beta, Chablis, 2020, 1500, bottle, Bar, 2", NEBBIOLO = "Alpha, Nebbiolo, 2019, 750, bottle, Cellar, 48";
const SPRITZ = "Delta, Spritz, 2020, 250, can, Bar, 6";

/** What was found, the records, the question, what the answer has to hold and what it must not. */
type Case = readonly [found: string, rows: readonly Row[], said: string, says: readonly RegExp[], never?: RegExp, entity?: Entity];

const STOCK: readonly Case[] = [
  ["S1", [MANO, A], "How many bottles of Cuvée A are left?", [/Alpha · Cuvée A/, /2 sealed/], /11|9 sealed|A Mano/],
  ["S2", [MANO], "How many bottles of Cuvée A are left?", [/“Cuvée A”/i], /9 sealed/],
  ["S3", ["Block 2, Cuvée 1, 2020, 750, bottle, Bar, 9"], "How many bottles of Cuvée 2 are left?", [/“Cuvée 2”/i], /9 sealed/],
  ["S4", ["Block 2, Cuvée 1, 2020, 750, bottle, Bar, 9", "Block 1, Cuvée 2, 2020, 750, bottle, Bar, 2"], "How many bottles of Cuvée 2 are left?", [/Block 1 · Cuvée 2/, /2 sealed/], /9 sealed|11/],
  ["S5", [BIN], "How many bottles of Bin 750 are left?", [/“Bin 750”/i], /9 sealed/],
  ["S6", [BIN], "How many bottles of Bin 2020 are left?", [/“Bin 2020”/i], /9 sealed/],
  ["S7", [BIN], "How many bottles of Bin 389 2020 are left?", [/9 sealed/]],
  ["S8", [RIGHT], "How many bottles of Turn Left are left?", [/“Turn Left”/i], /9 sealed/],
  ["S9", [B], "How many bottles of A Cuvée are left?", [/“A Cuvée”/i], /9 sealed/],
  ["S10", [A, MANO], "How many bottles of A are left?", [/“A”/i], /sealed/],
  ["S11", [MAGNUM_RED, RED], "How many bottles of Magnum Red are left?", [/Magnum Red/, /Beta · Red/, /9 sealed/, /2 sealed/], /11/],
  ["S12", [MAGNUM_RED, RED], "How many magnums of Red are left?", [/Beta · Red/, /2 sealed/], /Magnum Red|9 sealed/],
  ["S13", [CHABLIS, BIG], "How many magnums of Chablis are left?", [/1500 ml/, /2 sealed/], /9 sealed|11/],
  ["S14", [CHABLIS, BIG], "How many bottles of Chablis are left?", [/9 sealed/, /2 sealed/], /11|in all/],
  ["S15", [CHABLIS, BIG], "How many bottles of Chablis, not the magnum, are left?", [/“not/], /sealed/],
  ["S16", [SPRITZ], "How many cans of Spritz are left?", [/6 sealed/]],
  ["S17", [SPRITZ], "How many kegs of Spritz are left?", [/kegs/], /6 sealed/],
  ["S18", [SPRITZ], "How many bottles of Spritz are left?", [/bottles/], /6 sealed/],
  ["S19", [CHABLIS], "How many btls of Chablis are left?", [/9 sealed/]],
  ...["this morning", "this evening", "today", "tonight", "right now"].map((time, at): Case => [`S20.${at}`, [CHABLIS, NEBBIOLO], `What’s in stock ${time}?`, [/9 sealed/, /48 sealed/], /57/]),
  ["S21", [CHABLIS, NEBBIOLO], "What’s in stock?", [/9 sealed/, /48 sealed/], /57/],
  ["S22", ["Alpha, Nebbiolo, 2019, 750, bottle, Bar, 2", "Alpha, Nebbiolo, 2019, 750, bottle, Back Bar, 10"], "How many bottles of Nebbiolo are in Bar?", [/2 sealed/], /12|10 sealed/],
  ["S23", ["Alpha, Nebbiolo, 2019, 750, bottle, Bar, 2", "Alpha, Nebbiolo, 2019, 750, bottle, Back Bar, 10"], "How many bottles of Nebbiolo are left?", [/^Alpha · Nebbiolo · 2019 · 750 ml: 12 sealed in all/]],
  ["S24", ["Alpha, Nebbiolo, 2019, 750, bottle, Bar, 2", "Alpha, Nebbiolo, 2020, 750, bottle, Bar, 10"], "How many bottles of Nebbiolo are left?", [/2 sealed/, /10 sealed/], /12|in all/],
  ["S25", [CHABLIS, NEBBIOLO], "What are the selected wines?", [/9 sealed/], /48/, { kind: "wine", id: id(101) }],
  ["S26", [CHABLIS], "How many bottles of Chablis are in the garage?", [/garage/], /9 sealed/],
  ["S27", [CHABLIS], "How many bottles of broken Chablis are left?", [/broken/], /9 sealed/],
  ["S28", [CHABLIS], "How many bottles of Chablis 2021 are left?", [/2021/], /9 sealed/],
  ["S29", ["Zeta, Turn Left, 2020, 750, bottle, Bar, 9"], "How many bottles of Turn Left are left?", [/9 sealed/]],
  ["S30", [CHABLIS], "How much Chablis do we have left?", [/9 sealed/]],
  ["S31", [A, "Alpha, Cuvée B, 2020, 750, bottle, Bar, 9"], "How many Cuvée A bottles are left?", [/2 sealed/], /9 sealed/],
  ["S33", ["Beta, Chablis, 2020, 750, bottle, Bar, 300 ml", "Beta, Chablis, 2020, 750, bottle, Bar, 420 ml"], "How much is left in this bottle?", [/300 ml/], /420|720/, { kind: "bottle", id: id(501) }],
  ["S32", [CHABLIS, NEBBIOLO], "How many bottles are in the bar left?", [/9 sealed/], /48/],
];

const LISTS: readonly Case[] = [
  ["D1", [B], "Did we receive A Cuvée?", [/“A Cuvée”/i], /^1 delivery/],
  ["D2", [MANO, A], "Did we receive Cuvée A?", [/Alpha · Cuvée A/], /A Mano/],
  ["D3", [MAGNUM_RED, RED], "Did we receive Magnum Red?", [/Magnum Red/, /Beta · Red/], /24/],
  ["D4", [MAGNUM_RED], "Did we receive Magnum Red?", [/^1 delivery/, /Alpha · Magnum Red/], /No delivery/],
  ["D5", [BIN], "Did we receive Bin 2020?", [/“Bin 2020”/i], /^1 delivery/],
  ["D6", [CHABLIS, NEBBIOLO], "What came in this year?", [/Chablis/, /Nebbiolo/], /24/],
  ...["not today", "in the last 24 hours", "in the past two weeks", "between Monday and Friday", "on 12/20"].map((time, at): Case =>
    [`D7.${at}`, [CHABLIS, "Two Hands, Lot 24, 2020, 750, bottle, Bar, 6"], `Deliveries ${time}`, [new RegExp(`“${time}” isn’t a time`), /Chablis/, /Two Hands/]]),
  ["D8", [CHABLIS, BIG], "Did we receive Chablis, not the magnum?", [/“not/], /^\d deliver/],
  ["D9", [A, "Alpha, Cuvée B, 2020, 750, bottle, Bar, 9"], "When did the Cuvée A bottle arrive?", [/^1 delivery of Alpha · Cuvée A/], /Cuvée B/],
  ["D11", [CHABLIS, NEBBIOLO], "Did we receive a case of Chablis?", [/^1 delivery of Beta · Chablis/], /Nebbiolo/],
  ["D10", [CHABLIS], "Did we get a delivery of Chablis?", [/^1 delivery of Beta · Chablis/]],
  ["C8", [CHABLIS], "Can we receive 2018 Chablis?", [/Nothing on your wine list matches “2018 Chablis” exactly/], /^Yes/],
  ["C1", [MAGNUM_RED], "Can we receive Magnum Red?", [/^Yes\. Alpha · Magnum Red/]],
  ["C2", [MAGNUM_RED, RED], "Can we receive Magnum Red?", [/^Yes/, /Alpha · Magnum Red/, /Beta · Red/]],
  ["C3", [BIN], "Can we receive Bin 2020?", [/Nothing on your wine list matches “Bin 2020”/i], /^Yes/],
  ["C4", ["Beta, Chablis, 2020, 250, can, Bar, 6"], "Can we receive Chablis in bottles?", [/Nothing on your wine list matches/], /^Yes/],
  ["C5", [B], "Can we receive A Cuvée?", [/“A Cuvée”/i], /^Yes/],
  ["C6", [CHABLIS], "Can we receive 6 bottles of Chablis 2020?", [/^Yes\. Beta · Chablis/]],
  ["C7", [CHABLIS, BIG], "Can we receive Chablis, not the magnum?", [/“[^”]*not/], /^Yes/],
];

const SHORT: readonly (readonly [found: string, rows: readonly string[], said: string, says: readonly RegExp[], never?: RegExp, onPage?: number])[] = [
  ["V1", ["Alpha, B Cuvée, 2021, 750, -300"], "Why is A Cuvée short?", [/matches “A Cuvée”/i]],
  ["V2", ["Alpha, Cuvée A, 2021, 750, 0", "Alpha, Cuvée B, 2021, 750, -300"], "Why is Cuvée A short?", [/^No difference for “Cuvée A”/i], /300/],
  ["V3", ["Alpha, Magnum Red, 2021, 750, -300", "Beta, Red, 2021, 1500, 0"], "Why is Magnum Red short?", [/Alpha · Magnum Red · 2021 · 750 ml: 300 ml/]],
  ["V4", ["Alpha, Chablis, 2021, 750, -100", "Alpha, Chablis, 2021, 1500, -200"], "Why is this bottle short, not the magnum?", [/“not the magnum”/, /100 ml/, /200 ml/]],
  ["V5", ["Gamma, Bin 389, 2020, 750, -300"], "Why is Bin 2020 short?", [/matches “Bin 2020”/i]],
  ["V6", ["Alpha, Chablis, 2021, 750, -100", "Alpha, Chablis, 2021, 1500, -200"], "Why are the magnums of Chablis short?", [/1500 ml: 200 ml/], /100 ml/],
  ["V7", ["Alpha, Chablis, 2021, 750, -100", "Alpha, Merlot, 2021, 750, -200"], "Why are we short?", [/100 ml/, /200 ml/]],
  ["V8", ["Alpha, Chablis, 2021, 750, -100", "Alpha, Merlot, 2021, 750, -200"], "Why is this short?", [/100 ml/], /200 ml/, 0],
  ["V9", ["Alpha, Chablis, 2021, 750, -100", "Alpha, Merlot, 2021, 750, -200"], "Why is the Merlot short?", [/200 ml/], /100 ml/, 0],
  ["V10", ["Alpha, Chablis, 2021, 750, -100", "Cellar, Reserve, 2021, 750, 0"], "Why are we short in the cellar?", [/“cellar”/, /100 ml/]],
  ["V11", ["Alpha, Chablis, 2021, 750, -100", "Alpha, Merlot, 2021, 750, -200"], "Why is there a 750 ml shortage of Merlot?", [/200 ml/], /100 ml/],
];

describe("an answer says which wine was understood, and no other wine’s number", () => {
  test.each([...STOCK, ...LISTS].map((one) => [`${one[0]} “${one[2]}”`, one] as const))("%s", async (_, [, rows, said, says, never, entity]) => {
    const { cards, last } = await sayTable(rows, [said], entity);
    expect(cards).toEqual([]);
    for (const pattern of says) expect(last).toMatch(pattern);
    if (never) expect(last).not.toMatch(never);
  });

  test.each(SHORT.map((one) => [`${one[0]} “${one[2]}”`, one] as const))("%s", (_, [, rows, said, says, never, onPage]) => {
    const text = sayShort(rows, said, onPage);
    for (const pattern of says) expect(text).toMatch(pattern);
    if (never) expect(text).not.toMatch(never);
  });
});
