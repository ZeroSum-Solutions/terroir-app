import { describe, expect, it } from "vitest";

import type { HistoryLot } from "@/domains/analytics/market/history";
import { isStockLevelRefusal, parseLevel, saveStockLevelRequestSchema, sealedWords } from "./contract";
import { sealedOnHand } from "./on-hand";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const lot = (n: number, packageId: string) => ({
  lotId: id(n), packageId, receiptId: id(n + 100), receiptLineId: id(n + 200), receivedAt: "2026-11-01T10:00:00.000Z", correctsReceiptId: null,
}) as unknown as HistoryLot;
const sealed = (n: number, packageId: string, packageCount: number) => ({ lotId: id(n), packageId, packageCount, packageVolumeMl: 750 });
const none = { sealed: [], open: [], unseenLotIds: [] };
const openBottle = (n: number, packageId: string) => ({ lotId: id(n), packageId, remainingMl: 700 });
const facts = { lots: [] as HistoryLot[], reversedReceiptIds: new Set<string>(), stock: none };

describe("sealed packages on hand", () => {
  it("is zero for a wine that was never delivered", () => {
    expect(sealedOnHand(["a"], facts).get("a")).toBe(0);
  });
  it("adds each place once and leaves open bottles out", () => {
    const stock = { ...none, sealed: [sealed(1, "a", 4), sealed(1, "a", 2), sealed(2, "b", 9)], open: [openBottle(1, "a")] };
    const known = sealedOnHand(["a", "b"], { ...facts, lots: [lot(1, "a"), lot(2, "b")], stock });
    expect([known.get("a"), known.get("b")]).toEqual([6, 9]);
  });
  it("is zero when the only delivery was reversed", () => {
    expect(sealedOnHand(["a"], { ...facts, lots: [lot(1, "a")], reversedReceiptIds: new Set([id(101)]) }).get("a")).toBe(0);
  });
  it("stays unknown when a delivery has no balance, or a bottle stands where the read can't see", () => {
    const lots = [lot(1, "a")];
    expect(sealedOnHand(["a"], { ...facts, lots }).get("a")).toBeNull();
    expect(sealedOnHand(["a"], { ...facts, lots, stock: { ...none, sealed: [sealed(1, "a", 4)], unseenLotIds: [id(1)] } }).get("a")).toBeNull();
  });
  it("stays unknown when a delivery that was taken back still shows stock", () => {
    const back = { lots: [lot(1, "a"), lot(2, "a")], reversedReceiptIds: new Set([id(101)]) };
    const held = [sealed(1, "a", 3), sealed(2, "a", 4)];
    expect(sealedOnHand(["a"], { ...back, stock: { ...none, sealed: held } }).get("a")).toBeNull();
    expect(sealedOnHand(["a"], { ...back, stock: { ...none, sealed: [sealed(1, "a", 0), held[1]], open: [openBottle(1, "a")] } }).get("a")).toBeNull();
    expect(sealedOnHand(["a"], { ...back, stock: { ...none, sealed: [sealed(1, "a", 0), held[1]] } }).get("a")).toBe(4);
  });
  it("is no zero for a wine whose only delivery was taken back while a bottle of it stands somewhere", () => {
    const back = { lots: [lot(1, "a")], reversedReceiptIds: new Set([id(101)]) };
    for (const stock of [{ ...none, open: [openBottle(1, "a")] }, { ...none, unseenLotIds: [id(1)] }, { ...none, sealed: [sealed(1, "a", 2)] }]) {
      expect(sealedOnHand(["a"], { ...back, stock }).get("a")).toBeNull();
    }
  });
  it("refuses stock or a reversal of a delivery it does not know", () => {
    expect(() => sealedOnHand(["a"], { ...facts, stock: { ...none, unseenLotIds: [id(7)] } })).toThrow("facts_inconsistent");
    expect(() => sealedOnHand(["a"], { ...facts, stock: { ...none, sealed: [sealed(7, "a", 1)] } })).toThrow("facts_inconsistent");
    expect(() => sealedOnHand(["a"], { ...facts, stock: { ...none, open: [openBottle(7, "a")] } })).toThrow("facts_inconsistent");
    expect(() => sealedOnHand(["a"], { ...facts, reversedReceiptIds: new Set([id(107)]) })).toThrow("facts_inconsistent");
  });
});

describe("stock level contract", () => {
  it.each([["", null], ["  ", null], ["6", 6], [" 12 ", 12], ["9999", 9999], ["0", undefined], ["10000", undefined], ["1.5", undefined], ["-2", undefined], ["1e3", undefined], ["six", undefined]])("reads %j as %j", (text, level) => {
    expect(parseLevel(text)).toBe(level);
  });
  it("needs the number to be sent, even to clear it", () => {
    const save = { requestKey: id(1), businessId: id(2), venueId: id(3), packageId: id(4), expectedVersion: 0 };
    expect(saveStockLevelRequestSchema.safeParse(save).success).toBe(false);
    expect(saveStockLevelRequestSchema.safeParse({ ...save, minPackages: null }).success).toBe(true);
    for (const minPackages of [0, 10_000, 1.5, "6"]) expect(saveStockLevelRequestSchema.safeParse({ ...save, minPackages }).success).toBe(false);
  });
  it("gives ids in lower case", () => {
    const save = { requestKey: id(1), businessId: id(2), venueId: id(3), packageId: "ABCDEF00-0000-4000-8000-000000000004", expectedVersion: 0, minPackages: 1 };
    expect(saveStockLevelRequestSchema.parse(save).packageId).toBe(save.packageId.toLowerCase());
  });
  it("names the package", () => {
    expect([sealedWords(1, "bottle"), sealedWords(0, "bottle"), sealedWords(2, "bag_in_box"), sealedWords(1200, "can")]).toEqual(["1 sealed bottle", "0 sealed bottles", "2 sealed boxes", "1,200 sealed cans"]);
  });
  it("knows only its own refusals", () => {
    expect([isStockLevelRefusal("STOCK_LEVEL_STALE"), isStockLevelRefusal("toString")]).toEqual([true, false]);
  });
});
