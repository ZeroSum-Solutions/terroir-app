import { describe, expect, it } from "vitest";
import { cardSchema, isProposal } from "./cards";
import { COLLECTOR_UNKNOWN_SENTENCE, composeAnswer, composeToday, stockAt, UNKNOWN_SENTENCE } from "./compose";
import { stockAt as selectorStockAt } from "./selectors";
import { DELIVERY_ID, WINES } from "./fixtures";
import { confirmReceipt, initialState } from "./store";

const state = initialState();
const NOW = 1_800_000_000_000;

describe("composeToday", () => {
  it("service: brief, proposals, open bottles, then count progress", () => {
    const cards = composeToday(state, "service", NOW);
    expect(cards.map((card) => card.kind)).toEqual(["brief", "receive.commit", "open-bottle", "open-bottle", "open-bottle", "count-progress"]);
    for (const card of cards) expect(() => cardSchema.parse(card)).not.toThrow();
    expect(cards.filter(isProposal)).toHaveLength(1);
  });
  it("keeps the receive proposal after it resolves", () => {
    const received = confirmReceipt(state, DELIVERY_ID, NOW).state;
    expect(composeToday(received, "service", NOW).some((card) => card.kind === "receive.commit")).toBe(true);
  });
  it("brief chips point at cards in the same composition", () => {
    const cards = composeToday(state, "service", NOW);
    const brief = cards[0];
    if (brief.kind !== "brief") throw new Error("brief first");
    const ids = new Set(cards.map((card) => card.id));
    for (const part of brief.sentence) if ("targetCardId" in part) expect(ids.has(part.targetCardId)).toBe(true);
  });
  it("collector: brief, drink-soon, pick, stock-rows", () => {
    const cards = composeToday(state, "collector", NOW);
    expect(cards.map((card) => card.kind)).toEqual(["brief", "drink-soon", "pick", "stock-rows"]);
    for (const card of cards) expect(() => cardSchema.parse(card)).not.toThrow();
  });
  it("collector brief counts every bottle to drink soon; only the card preview is capped at three", () => {
    const cards = composeToday(state, "collector", NOW);
    const [brief, soon] = cards;
    if (brief.kind !== "brief" || soon.kind !== "drink-soon") throw new Error("brief, then drink-soon");
    expect(brief.sentence.some((part) => "label" in part && part.label === "5 bottles to drink soon")).toBe(true);
    expect(soon.bottleIds).toHaveLength(3);
  });
});

describe("composeAnswer", () => {
  it("answers where a wine is with a location card and a lit slot", () => {
    const [card] = composeAnswer(state, "Where is the Hillside Pinot Noir?", NOW);
    expect(card).toMatchObject({ kind: "location", wineId: WINES.pinot.wineId });
    if (card.kind === "location") expect(card.litSlotId).not.toBeNull();
  });
  it("turns a pour into a service.record proposal", () => {
    const [card] = composeAnswer(state, "Log a 150 ml pour from the open Chardonnay", NOW);
    expect(card).toMatchObject({ kind: "service.record", action: "pour", ml: 150, expectedVersion: 2 });
  });
  it("returns one note for anything else", () => {
    expect(composeAnswer(state, "Sing a song", NOW)).toEqual([expect.objectContaining({ kind: "note", text: UNKNOWN_SENTENCE })]);
  });
});

describe("composeAnswer on Collector", () => {
  it("falls back to a cellar-only note that offers no pour, open or count", () => {
    const [card, ...rest] = composeAnswer(state, "Sing a song", NOW, "collector");
    expect(rest).toEqual([]);
    expect(card).toMatchObject({ kind: "note", text: COLLECTOR_UNKNOWN_SENTENCE });
    expect(COLLECTOR_UNKNOWN_SENTENCE).not.toMatch(/\b(?:pour|open|count)/i);
    expect(COLLECTOR_UNKNOWN_SENTENCE).not.toBe(UNKNOWN_SENTENCE);
  });
  it("keeps the service fallback when no mode is given or the mode is service", () => {
    expect(composeAnswer(state, "Sing a song", NOW)).toEqual(composeAnswer(state, "Sing a song", NOW, "service"));
    expect(composeAnswer(state, "Sing a song", NOW, "service")[0]).toMatchObject({ text: UNKNOWN_SENTENCE });
  });
  it("passes the mode to the rules, so a cellar question is answered from the cellar", () => {
    const [card] = composeAnswer(state, "Where is the Hillside Pinot Noir?", NOW, "collector");
    expect(card.kind).not.toBe("location");
  });
});

describe("stockAt", () => {
  it("is the one selector, re-exported here for the screens", () => {
    expect(stockAt).toBe(selectorStockAt);
  });
  it("reads 7:00 pm local time before any change, in every time zone", () => {
    const at = new Date(stockAt(initialState()));
    expect([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()]).toEqual([2026, 11, 15, 19, 0]);
  });
  it("follows the newest confirmed change once there is one", () => {
    const received = confirmReceipt(state, DELIVERY_ID, NOW).state;
    expect(stockAt(received)).toBe(NOW);
  });
});
