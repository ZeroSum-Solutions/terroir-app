// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { readPosWorkspace } from "@/adapters/pilot/pos-read";
import type { readReceiptHistory } from "@/adapters/pilot/receiving-history";

import { RECEIPT_PAGE, shortAnswer } from "./load-answers";
import { MARKERS, SIZES, receiptCount, wineLines } from "./load-plan";

const size = SIZES.trial.large, short = shortAnswer("large", size), marker = MARKERS.large;
const [first] = wineLines("large", 1);
// The names are held to what the adapters return, so a renamed field fails here and not in a long run.
type Stock = Awaited<ReturnType<typeof readPhysicalStock>>;
type Sales = Awaited<ReturnType<typeof readPosWorkspace>>;
type Receipt = Awaited<ReturnType<typeof readReceiptHistory>>[number];
const many = <T extends object = object>(count: number, row: (n: number) => T = () => ({}) as T) => Array.from({ length: count }, (_, n) => row(n));

const stock = { lots: many<{ identity: Pick<Stock["lots"][number]["identity"], "producerName" | "wineName"> }>(120, () => ({ identity: { producerName: first.producer, wineName: first.wine } })), bottles: many(40) } satisfies Partial<Record<keyof Stock, object[]>>;
const sales = { observations: many<Pick<Sales["observations"][number], "sourceRef">>(40, (n) => ({ sourceRef: `${marker} check ${n + 1}` })), events: many(85), links: many(20),
  packages: many<Pick<Sales["packages"][number], "label">>(1, () => ({ label: `${first.producer} · ${first.wine} · 2012 · 750 ml` })) } satisfies Partial<Record<keyof Sales, object[]>>;
const receipts = many<Pick<Receipt, "sourceRef">>(receiptCount(size), (n) => ({ sourceRef: `${marker} delivery ${n + 1}` }));
const answer = { text: `- ${first.producer} · ${first.wine} · 2012 · 750 ml: 3 sealed`, evidence: [{}] };

describe("what a measured answer must hold", () => {
  it("passes a whole answer, with finished bottles or without, by page or in full", () => {
    expect(short("stock", 0, stock)).toBeNull();
    expect(short("stock", 0, { ...stock, bottles: many(240) })).toBeNull();
    expect(short("sales", 0, sales)).toBeNull();
    expect(short("receipts", 0, receipts)).toBeNull();
    expect(short("receipts", 0, { rows: receipts.slice(-RECEIPT_PAGE), nextCursor: "next" })).toBeNull();
    expect(short("assistant", 0, answer)).toBeNull();
    expect(short("assistant", 1, { ...answer, text: `${marker} Copperlea` })).toBeNull();
  });

  it.each(["stock", "sales", "receipts", "assistant"] as const)("fails an empty %s answer", (operation) => {
    for (const empty of [null, {}, [], { lots: [], bottles: [], observations: [], events: [], links: [], packages: [], rows: [], text: "", evidence: [] }]) expect(short(operation, 0, empty)).not.toBeNull();
  });

  it("says what is missing from a cut answer", () => {
    expect(short("stock", 0, { ...stock, lots: stock.lots.slice(1) })).toBe("119 lots, expected at least 120");
    expect(short("stock", 0, { ...stock, bottles: many(39) })).toBe("39 bottles, expected at least 40");
    expect(short("sales", 0, { ...sales, events: many(84) })).toBe("84 pours, expected at least 85");
    expect(short("sales", 0, { ...sales, links: [] })).toBe("0 matches, expected at least 20");
    const { packages: _packages, ...noWines } = sales;
    for (const cut of [noWines, { ...sales, packages: [] }, { ...sales, packages: [{ label: `${marker} Copperlea · 2012 · 750 ml` }] }]) expect(short("sales", 0, cut)).toBe(`${first.producer} ${first.wine} to sell is not in it`);
    expect(short("receipts", 0, receipts.slice(1))).toBe("119 receipt lines, expected at least 120");
    expect(short("receipts", 0, { rows: receipts.slice(0, 49) })).toBe("49 receipt lines, expected at least 50");
    expect(short("assistant", 0, { ...answer, evidence: [] })).toBe("0 cited records, expected at least 1");
  });

  it("fails an answer of the right length that is not of the seeded business", () => {
    expect(short("stock", 0, { ...stock, lots: many(120) })).toBe(`${first.producer} ${first.wine} is not in it`);
    expect(short("sales", 0, { ...sales, observations: many(40) })).toBe(`${marker} check 1 is not in it`);
    expect(short("receipts", 0, many(120, () => ({ sourceRef: "INV-1" })))).toBe(`a ${marker} delivery is not in it`);
    // The first question names one wine, so another one of the same business does not answer it.
    expect(short("assistant", 0, { ...answer, text: `${marker} Copperlea` })).toBe(`${first.producer} · ${first.wine} is not in it`);
  });
});
