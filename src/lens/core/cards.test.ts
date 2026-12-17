import { describe, expect, it } from "vitest";
import { cardSchema, isFact, isProposal, parseCard } from "./cards";

const source = { kind: "stock" as const, at: 1 };

describe("card catalogue", () => {
  it("accepts every kind with its slots", () => {
    expect(parseCard({ id: "a", kind: "receive.commit", source, deliveryId: "d" }).kind).toBe("receive.commit");
    expect(parseCard({ id: "b", kind: "brief", source, sentence: [{ text: "Hi " }, { label: "2 open", targetCardId: "c" }] }).kind).toBe("brief");
  });
  it("refuses unknown kinds, display numbers and oversized lists", () => {
    expect(() => parseCard({ id: "a", kind: "chat", source })).toThrow();
    expect(() => parseCard({ id: "a", kind: "open-bottle", source, bottleId: "b", ml: "600 ml" })).toThrow();
    expect(cardSchema.safeParse({ id: "a", kind: "stock-rows", source, wineIds: ["1", "2", "3", "4", "5", "6"] }).success).toBe(false);
    expect(cardSchema.safeParse({ id: "a", kind: "drink-soon", source, bottleIds: ["1", "2", "3", "4"] }).success).toBe(false);
  });
  it("marks proposals and fact chips", () => {
    expect(isProposal(parseCard({ id: "a", kind: "service.record", source, bottleId: "b", lotId: null, placeId: null, action: "pour", ml: 150, expectedVersion: 2 }))).toBe(true);
    const open = { id: "a", kind: "service.record", source, action: "open", ml: 0, expectedVersion: 0 };
    expect(cardSchema.safeParse({ ...open, bottleId: null, lotId: "l", placeId: "p" }).success).toBe(true);
    expect(cardSchema.safeParse({ ...open, bottleId: "b", lotId: null, placeId: null }).success).toBe(false);
    expect(isProposal(parseCard({ id: "a", kind: "note", source, text: "Hello." }))).toBe(false);
    expect(isFact({ label: "x", targetCardId: "y" })).toBe(true);
    expect(isFact({ text: "x" })).toBe(false);
  });
});
