import { describe, expect, it } from "vitest";
import { cardSchema } from "@/lens/core/cards";
import { composeAnswer, composeToday, stockAt, UNKNOWN_SENTENCE } from "@/lens/core/compose";
import { BOTTLES, DELIVERY_ID, lotIdFor, PLACES, shelvesFixture, WINES } from "@/lens/core/fixtures";
import { confirmReceipt, initialState, openBottle, recordPour, undoLast } from "@/lens/core/store";
import { matchIntent } from "./intents";

const NOW = 1_800_000_000_000;
const state = initialState();
const firstSlotOf = (wineId: string) => shelvesFixture().flatMap((shelf) => shelf.slots).find((slot) => slot.wineId === wineId)?.slotId;
const ask = (sentence: string, s = state) => {
  const cards = matchIntent(s, sentence, NOW);
  for (const card of cards ?? []) expect(() => cardSchema.parse(card)).not.toThrow();
  return cards;
};

describe("where is <wine>", () => {
  it("returns one location card lit at the first slot that holds the wine", () => {
    expect(ask("Where is the Hillside Pinot Noir?")).toEqual([expect.objectContaining({ kind: "location", wineId: WINES.pinot.wineId, litSlotId: firstSlotOf(WINES.pinot.wineId) })]);
  });
  it("ignores case and accents and takes the wine by producer, name or vintage", () => {
    expect(ask("WHERE IS FENNWICK HARBOUR ROSE")?.[0]).toMatchObject({ kind: "location", wineId: WINES.rose.wineId });
    expect(ask("where is the Coastal Chardonnáy")?.[0]).toMatchObject({ kind: "location", wineId: WINES.chardonnay.wineId });
    expect(ask("where's ashgrove")?.[0]).toMatchObject({ kind: "location", wineId: WINES.syrah.wineId });
    expect(ask("Where is the 2018?")?.[0]).toMatchObject({ kind: "location", wineId: WINES.cabernet.wineId });
  });
  it("accepts a curly apostrophe, a missing apostrophe and \"where are\"", () => {
    for (const sentence of ["Where\u2019s the pinot", "Where\u2018s the pinot", "wheres the pinot", "Where are the pinot", "where is the pinot"]) {
      expect(ask(sentence)?.[0]).toMatchObject({ kind: "location", wineId: WINES.pinot.wineId });
    }
  });
  it("gives a null lit slot when no shelf holds the wine", () => {
    expect(ask("Where is the Gravel Bench Cabernet?")?.[0]).toMatchObject({ kind: "location", litSlotId: null });
  });
  it("answers an unknown wine with one note that says so", () => {
    const cards = ask("Where is the Moonfield Merlot?");
    expect(cards).toHaveLength(1);
    expect(cards?.[0]).toMatchObject({ kind: "note" });
    if (cards?.[0].kind === "note") expect(cards[0].text).toMatch(/I don't know a wine called "moonfield merlot"/);
  });
});

describe("what is open", () => {
  it("returns one open-bottle card per open bottle", () => {
    const cards = ask("What is open?");
    expect(cards?.map((card) => card.kind)).toEqual(["open-bottle", "open-bottle", "open-bottle"]);
    expect(cards?.map((card) => card.kind === "open-bottle" && card.bottleId)).toEqual([BOTTLES.chardonnay, BOTTLES.pinot, BOTTLES.brut]);
    expect(ask("what's open")?.[0].kind).toBe("open-bottle");
  });
  it("leaves out a bottle at 0 ml", () => {
    const emptied = recordPour(state, BOTTLES.chardonnay, 600, 2, NOW).state;
    expect(ask("What is open?", emptied)).toHaveLength(2);
  });
});

describe("log a pour", () => {
  it("proposes a service.record pour on the open bottle with its current version", () => {
    expect(ask("Log a 150 ml pour from the open Chardonnay")).toEqual([expect.objectContaining({
      kind: "service.record", action: "pour", bottleId: BOTTLES.chardonnay, lotId: null, placeId: null, ml: 150, expectedVersion: 2 })]);
  });
  it("reads the short form and follows the bottle's version", () => {
    const poured = recordPour(state, BOTTLES.pinot, 100, 1, NOW).state;
    expect(ask("pour 125ml of Northline", poured)?.[0]).toMatchObject({ kind: "service.record", bottleId: BOTTLES.pinot, ml: 125, expectedVersion: 2 });
  });
  it("reads 150ml and 150 ml, with the connector of or from left out", () => {
    for (const sentence of ["pour 150ml chardonnay", "Pour 150 ml chardonnay", "pour 150ml of chardonnay", "pour 150 ml from the chardonnay"]) {
      expect(ask(sentence)?.[0]).toMatchObject({ kind: "service.record", bottleId: BOTTLES.chardonnay, ml: 150 });
    }
  });
  it("does not read a refusal or a how-to question as a pour request", () => {
    for (const sentence of ["Do not pour 150 ml Chardonnay", "Don't pour 150 ml of Chardonnay", "Please never pour 150 ml Chardonnay",
      "How do I pour 150 ml into a Chardonnay glass?", "Do not log a 150 ml pour from the Chardonnay", "I would pour 150 ml Chardonnay"]) {
      expect(matchIntent(state, sentence, NOW)).toBeNull();
      expect(matchIntent(state, sentence, NOW, "collector")).toBeNull();
    }
  });
  it("accepts a polite request that starts with the verb", () => {
    for (const sentence of ["Please pour 150 ml Chardonnay", "Can you log a 150 ml pour from the Chardonnay?", "can you please pour 150ml of chardonnay"]) {
      expect(ask(sentence)?.[0]).toMatchObject({ kind: "service.record", bottleId: BOTTLES.chardonnay, ml: 150 });
    }
  });
  it("answers a wine with no open bottle with one note and nothing else", () => {
    const cards = ask("Log a 150 ml pour from the open Granite Syrah");
    expect(cards).toEqual([expect.objectContaining({ kind: "note", text: `There is no open bottle of ${WINES.syrah.producerName} Granite Syrah 2019.` })]);
  });
  it("answers an unknown wine with a note", () => {
    expect(ask("pour 150 ml of Moonfield Merlot")).toEqual([expect.objectContaining({ kind: "note" })]);
  });
});

describe("log a pour when the wine is open in more than one place", () => {
  const opened = openBottle(state, lotIdFor("chardonnay"), PLACES.coolRoom.id, NOW);
  if (!opened.ok) throw new Error("the cool room has sealed Chardonnay");
  const two = opened.state;
  const coolBottle = two.venue.bottles.at(-1)!.bottle.bottleId;

  it("pours from the bottle in the place the request names", () => {
    for (const sentence of ["Log a 150 ml pour from the Chardonnay in the Cool room", "Log a 150 ml pour from the cool room Chardonnay"]) {
      expect(ask(sentence, two)).toEqual([expect.objectContaining({ kind: "service.record", bottleId: coolBottle, ml: 150, expectedVersion: 1 })]);
    }
    expect(ask("Log a 150 ml pour from the Chardonnay at the Bar", two)?.[0]).toMatchObject({ kind: "service.record", bottleId: BOTTLES.chardonnay });
  });
  it("asks for a bottle choice when no place is named", () => {
    const cards = ask("Log a 150 ml pour from the open Chardonnay", two);
    expect(cards?.map((card) => card.kind)).toEqual(["note", "open-bottle", "open-bottle"]);
    expect(cards?.slice(1).map((card) => card.kind === "open-bottle" && card.bottleId)).toEqual([BOTTLES.chardonnay, coolBottle]);
    expect(cards?.[0]).toMatchObject({ text: "Coastal Chardonnay is open in 2 places: Bar and Cool room. Name the place, or log the pour on one bottle below." });
  });
  it("says so when the named place has no open bottle of the wine", () => {
    const cards = ask("Log a 150 ml pour from the Chardonnay in the Main cellar", two);
    expect(cards).toEqual([expect.objectContaining({ kind: "note", text: "There is no open bottle of Meridian Estate Coastal Chardonnay 2022 in the Main cellar." })]);
  });
});

describe("what should I count", () => {
  it("returns the count-progress card for the open count", () => {
    expect(ask("What should I count?")).toEqual([expect.objectContaining({ kind: "count-progress", placeId: state.count.placeId, shelfId: state.count.shelfId })]);
  });
});

describe("anything else", () => {
  it("returns null, so core shows the fallback note", () => {
    expect(matchIntent(state, "Sing a song", NOW)).toBeNull();
    expect(matchIntent(state, "   ", NOW)).toBeNull();
    expect(composeAnswer(state, "Sing a song", NOW)).toEqual([expect.objectContaining({ kind: "note", text: UNKNOWN_SENTENCE })]);
  });
});

describe("ask on Collector answers from the cellar", () => {
  const cellar = (sentence: string) => {
    const cards = matchIntent(state, sentence, NOW, "collector");
    for (const card of cards ?? []) expect(() => cardSchema.parse(card)).not.toThrow();
    return cards;
  };
  it("says where a wine is in the cellar, not in the venue", () => {
    const cards = cellar("Where is the Granite Syrah?");
    expect(cards).toEqual([expect.objectContaining({ kind: "note" })]);
    expect(cards?.[0]).toMatchObject({ text: "Ashgrove Vineyards Granite Syrah 2019: 2 bottles in your cellar, Rack 2 · Shelf A · Slot 1 and Rack 2 · Shelf B · Slot 2." });
  });
  it("says so when the cellar holds none of the wine", () => {
    // A cellar without the Pinot, which the venue still holds.
    const without = { ...state, collector: { ...state.collector, bottles: state.collector.bottles.filter((b) => b.wineId !== WINES.pinot.wineId) } };
    const cards = matchIntent(without, "Where is the Hillside Pinot Noir?", NOW, "collector");
    expect(cards).toEqual([expect.objectContaining({ kind: "note", text: "There is no Northline Cellars Hillside Pinot Noir 2021 in your cellar." })]);
  });
  it("scopes out venue-only requests: pours, open bottles and counts", () => {
    for (const sentence of ["Log a 150 ml pour from the open Chardonnay", "What is open?", "What should I count?"]) {
      expect(cellar(sentence)).toEqual([expect.objectContaining({ kind: "unavailable" })]);
    }
  });
});

describe("stock time", () => {
  const SEVEN_PM = new Date(2026, 11, 15, 19, 0).getTime();
  // Wall-clock times far from 7:00 pm: a card must never carry one.
  const WALL = NOW + 3 * 3_600_000;
  const stamps = (sentence: string, s = state, mode: "service" | "collector" = "service") =>
    (matchIntent(s, sentence, WALL, mode) ?? []).flatMap((card) => card.source.kind === "stock" ? [card.source.at] : []);
  const todayAt = (s = state) => {
    const brief = composeToday(s, "service", WALL)[0];
    return brief.source.kind === "stock" ? brief.source.at : null;
  };
  const locationAt = (s = state) => {
    const [card] = composeAnswer(s, "Where is the Hillside Pinot Noir?", WALL);
    expect(card.kind).toBe("location");
    return card.source.kind === "stock" ? card.source.at : null;
  };

  it("stamps an ask location card with the time Today reads: 7:00 pm on a fresh state", () => {
    expect(locationAt()).toBe(SEVEN_PM);
    expect(locationAt()).toBe(todayAt());
    expect(locationAt()).toBe(stockAt(state));
  });
  it("reads 7:00 pm again after a confirmed receipt is undone", () => {
    const received = confirmReceipt(state, DELIVERY_ID, NOW);
    const undone = undoLast(received.state, NOW + 1_000);
    expect(undone.log.at(-1)?.undone).toBe(true);
    expect(locationAt(undone)).toBe(SEVEN_PM);
    expect(todayAt(undone)).toBe(SEVEN_PM);
  });
  it("agrees with Today while a confirm is live, and takes the time of the confirm", () => {
    const received = confirmReceipt(state, DELIVERY_ID, NOW).state;
    expect(received.undo).not.toBeNull();
    expect(locationAt(received)).toBe(NOW);
    expect(todayAt(received)).toBe(NOW);
  });
  it("stamps every stock card an intent returns, whatever the wall clock says", () => {
    // The Cool room has sealed Chardonnay, so a second bottle is open in a second place.
    const opened = openBottle(state, lotIdFor("chardonnay"), PLACES.coolRoom.id, NOW);
    expect(opened.ok).toBe(true);
    const twoOpen = opened.state;
    const sentences = ["What is open?", "What should I count?", "Where is the Hillside Pinot Noir?", "Where is the Moonfield Merlot?",
      "Log a 150 ml pour from the Moonfield Merlot", "Log a 150 ml pour from the Coastal Chardonnay in the Cool room", "Log a 150 ml pour from the Coastal Chardonnay"];
    for (const s of [state, twoOpen]) {
      for (const sentence of sentences) {
        const found = stamps(sentence, s);
        for (const at of found) expect(at).toBe(stockAt(s));
      }
    }
    // A note and one open-bottle card per open bottle, all stamped.
    expect(stamps("Log a 150 ml pour from the Coastal Chardonnay", twoOpen)).toEqual([stockAt(twoOpen), stockAt(twoOpen), stockAt(twoOpen)]);
    expect(stockAt(twoOpen)).toBe(NOW);
    expect(stamps("What is open?")).toHaveLength(3);
    expect(stamps("What should I count?")).toEqual([SEVEN_PM]);
  });
  it("stamps the Collector notes with the stock time too", () => {
    expect(stamps("Where is the Hillside Pinot Noir?", state, "collector")).toEqual([SEVEN_PM]);
  });
});
