import { describe, expect, it } from "vitest";

import type { TurnContext } from "@/domains/agents/conversation";
import { bottle, catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { GUIDED_DEMO_HELP_TEXT } from "../index";

type Entity = NonNullable<TurnContext["screen"]["entity"]>;
type Identity = ReturnType<typeof identity>;
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Identity> = {}) => identity(n, { producerName, wineName, vintageYear, ...more });
const OLD = wine(1, "Alpha", "Nebbiolo", 2019), NEW = wine(2, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(3, "Beta", "Chablis", 2021);
const UNDATED = identity(4, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: null, vintageKind: "unknown" });
const at = (locationLabel: string) => ({ locationLabel });
const list = (...wines: Identity[]): FakeData => ({ catalog: wines.map((item) => catalogEntry(Number(item.packageId.slice(-3)) - 200, item)) });
const packageId = (item: Identity) => item.packageId;

const COUNT = "I counted 4 bottles of Nebbiolo";
const RECEIVE = "Receive 6 bottles of Nebbiolo";
const sealed = (lotN: number, place: number, countedPackages: number) => ({ kind: "sealed", lotId: id(300 + lotN), custodyLocationId: id(400 + place), countedPackages });

async function converse(messages: string[], data: FakeData) {
  const chat = guidedConversation(data);
  const texts: string[] = [];
  for (const message of messages) texts.push((await chat.say(message)).text);
  return {
    chat, texts, last: texts.at(-1)!, counts: chat.counts.map((count) => count.items),
    receives: chat.receives.map(({ payload }) => { const sent = payload as { packageId: string; packageCount: string; sourceRef: string }; return [sent.packageId, sent.packageCount, sent.sourceRef] as const; }),
  };
}

const twoRacks = (): FakeData => ({ stock: { lots: [lot(1, 1, 4, OLD, at("Rack 2")), lot(2, 2, 5, OLD, at("Rack 12")), lot(3, 3, 5, NEW, at("Bin 6"))], bottles: [] } });
const stock = (): FakeData => ({ stock: { lots: [lot(1, 1, 4, OLD, at("Cellar")), lot(2, 1, 5, NEW, at("Cellar")), lot(3, 2, 5, NEW, at("Bin A"))], bottles: [] } });

describe("a number in an answer about a count", () => {
  it.each([
    [["the Rack 2 bottles"], sealed(1, 1, 4)],
    [["the rack 12 bottle"], sealed(2, 2, 4)],
    [["the rack 12 bottle", "2019"], sealed(2, 2, 4)],
    [["6 bottles in Rack 2"], sealed(1, 1, 6)],
    [["it was 6 bottles", "2020"], sealed(3, 3, 6)],
    [["Bin 6"], sealed(3, 3, 4)],
    [["4 bottles in bin 6"], sealed(3, 3, 4)],
  ])("reads %j as the place, or as a clear new amount", async (answers, expected) => {
    expect((await converse([COUNT, ...answers], twoRacks())).counts[0]).toEqual([expected]);
  });

  it("asks when a number could be either, and keeps the first amount", async () => {
    for (const words of ["actually it was 6", "6 bottles"]) {
      const { texts, counts } = await converse([COUNT, words, "Rack 2"], twoRacks());
      expect(texts[1], words).toContain("That number could be an amount or part of a name or place, so it wasn’t used.");
      expect(counts, words).toEqual([[sealed(1, 1, 4)]]);
    }
  });

  it("takes the amount when it is said the way the reply asks", async () => {
    expect((await converse([COUNT, "6 bottles", "it was 6 bottles", "Rack 2"], twoRacks())).counts).toEqual([[sealed(1, 1, 6)]]);
  });

  it("does not count bottles as ml", async () => {
    const data = { stock: { lots: [lot(1, 1, 4, CHABLIS)], bottles: [bottle(1, 1, 1, "open", 450, CHABLIS)] } };
    const { texts, counts } = await converse(["I counted 1.5 ml of Chablis", "4 bottles", "4"], data);
    expect(texts[1]).toContain("Give a whole number for the ml left in the bottle.");
    expect(counts).toEqual([[{ kind: "bottle", bottleId: id(501), countedRemainingMl: 4 }]]);
  });
});

describe("a number in an answer about a delivery", () => {
  const MAGNUM = wine(5, "Alpha", "Nebbiolo", 2019, { volumeMl: 1500 });
  it.each([["the 750 bottles"], ["750 ml"], ["750"], ["the 750 bottles", "750 ml"]])("reads %j… as a size", async (...answers) => {
    expect((await converse([RECEIVE, ...answers], list(OLD, MAGNUM))).receives[0]).toEqual([packageId(OLD), "6", "Ask Terroir"]);
  });

  it("does not take cans for bottles, and keeps cases as cases until a bottle count is given", async () => {
    const cans = await converse(["Receive 2 cases of Chablis", "12 cans", "12 bottles"], list(CHABLIS));
    expect(cans.texts[1]).toContain("so say how many bottles arrived");
    expect(cans.receives.map((sent) => sent[1])).toEqual(["12"]);
    const zero = await converse(["Receive 0 cases of Chablis", "2", "12"], list(CHABLIS));
    expect(zero.texts[0]).toContain("Say how many arrived as a whole number");
    expect(zero.texts[1]).toContain("so say how many bottles arrived");
    expect(zero.receives.map((sent) => sent[1])).toEqual(["12"]);
  });

  it("takes the amount with the wine said again", async () => {
    const { receives } = await converse(["Receive 2 cases of Nebbiolo", "2019", "12 bottles of the 2019"], list(OLD, NEW));
    expect(receives).toEqual([[packageId(OLD), "12", "Ask Terroir"]]);
  });
});

describe("a count said while a delivery is open", () => {
  it.each([["Receive 2 cases of Chablis", "I counted 12 bottles"], [RECEIVE, "I counted 2019"], [RECEIVE, "counted 2019"]])("%j then %j never becomes a delivery", async (first, second) => {
    const { receives, last } = await converse([first, second], { ...stock(), ...list(OLD, NEW, CHABLIS) });
    expect(receives).toEqual([]);
    expect(last).toMatch(/Which one did you count\?|No count was prepared\./);
  });
});

describe("a count said again", () => {
  it.each([["I counted 4 of the 2019", 4], ["I counted 6 of the 2019", 6]])("joins %j to the wine named before it", async (words, amount) => {
    const data = { stock: { lots: [lot(1, 1, 4, NEW, at("Cellar")), lot(2, 1, 5, wine(5, "Alpha", "Nebbiolo", 2021), at("Cellar")), lot(3, 1, 5, wine(6, "Beta", "Chablis", 2019), at("Cellar"))], bottles: [] } };
    const other = await converse([COUNT, words], data);
    expect(other.last).toContain("Nothing there fits that answer.");
    expect(other.counts).toEqual([]);
    expect((await converse([COUNT, words], stock())).counts).toEqual([[sealed(1, 1, amount)]]);
  });
});

describe("a message that is not an answer", () => {
  const all = () => ({ ...stock(), ...list(OLD, NEW, CHABLIS) });
  it.each(["Is 2019 open?", "Is the 2019 open?", "stock?", "Change the music", "Latest delivery?", "was it 2019", "does 2019 taste good", "open the 2019"])("drops the request on %j", async (words) => {
    for (const first of [COUNT, RECEIVE]) {
      const { texts, counts, receives } = await converse([first, words, "2019"], all());
      expect(texts[2], first).toContain(GUIDED_DEMO_HELP_TEXT);
      expect([...counts, ...receives]).toEqual([]);
    }
  });

  it.each(["cancel the count", "Cancel the delivery.", "please cancel my request", "stop this count"])("cancels on %j", async (words) => {
    expect((await converse([COUNT, words], all())).last).toContain("OK, no count was prepared.");
    expect((await converse([RECEIVE, words], all())).last).toContain("OK, no delivery was prepared.");
  });
});

describe("a place in an answer", () => {
  const cellar = (): FakeData => ({ stock: { lots: [lot(1, 1, 4, OLD, at("Cellar")), lot(2, 1, 5, wine(2, "Barone", "Nebbiolo", 2018), at("Cellar"))], bottles: [] } });
  it.each(["in the bar", "bar", "at the bar"])("never matches %j to a producer", async (words) => {
    expect((await converse([COUNT, words], cellar())).counts).toEqual([]);
  });

  it("never matches a place in the first message to a producer or to part of a place", async () => {
    const producer = await converse(["I counted 4 bottles of Nebbiolo in the bar"], cellar());
    expect(producer.last).toContain("No sealed stock here matches that");
    const part = await converse(["I counted 4 bottles of Nebbiolo in the bar", "yes"], { stock: { lots: [lot(1, 1, 4, OLD, at("Barrel room"))], bottles: [] } });
    expect(part.texts[0]).toContain("No place here has exactly the name you said. Is it the one you counted?");
    expect([producer.counts, part.counts]).toEqual([[], [[sealed(1, 1, 4)]]]);
    expect((await converse(["I counted 4 bottles of Nebbiolo in the cellar", "2019"], cellar())).counts).toEqual([[sealed(1, 1, 4)]]);
  });

  it("still finds a wine whose own name holds 'at', and shows it first", async () => {
    const data = { stock: { lots: [lot(1, 1, 4, wine(1, "Alpha", "Meadow at Dawn", 2019), at("Cellar"))], bottles: [] } };
    expect((await converse(["I counted 4 bottles of Meadow at Dawn", "yes"], data)).counts).toEqual([[sealed(1, 1, 4)]]);
  });

  it("never settles on part of a word", async () => {
    const { texts, counts } = await converse([COUNT, "baro", "yes"], cellar());
    expect(texts[1]).toContain("This is only part of a name on the list. Is it the one you counted?");
    expect(counts).toEqual([[sealed(2, 1, 4)]]);
  });
});

describe("a wine whose vintage isn't recorded", () => {
  it.each([[["Receive 6 bottles of Nebbiolo", "2019"], [NEW, UNDATED]], [["Receive 6 bottles of Nebbiolo 2019"], [UNDATED]]])("is shown for a yes after %j", async (messages, wines) => {
    const { last, chat, receives } = await converse(messages, list(...wines));
    expect(last).toContain("Its vintage isn’t recorded on your list. Is it the one that arrived?");
    expect(receives).toEqual([]);
    await chat.say("yes");
    expect(chat.receives).toMatchObject([{ payload: { packageId: packageId(UNDATED), packageCount: "6" } }]);
  });
});

describe("records that change between messages", () => {
  const swap = async (first: string[], then: FakeData, answer: string, data: FakeData) => {
    const chat = guidedConversation(data);
    for (const message of first) await chat.say(message);
    Object.assign(chat.data, then);
    return { chat, text: (await chat.say(answer)).text };
  };

  it("does not put another wine in place of the one the cases question named", async () => {
    const { chat, text } = await swap(["Receive 2 cases of Nebbiolo"], list(NEW), "12", list(OLD));
    expect(text).toContain("This one wasn’t on the last list. Is it the one that arrived?");
    expect(chat.receives).toEqual([]);
    await chat.say("yes");
    expect(chat.receives).toMatchObject([{ payload: { packageId: packageId(NEW), packageCount: "12" } }]);
  });

  it("does not take 'yes' for the only wine left of a list", async () => {
    const delivery = await swap([RECEIVE], list(NEW), "yes", list(OLD, NEW));
    expect(delivery.text).toContain("Only this one is left to choose from. Is it the one that arrived?");
    const count = await swap([COUNT], { stock: { lots: [lot(2, 1, 5, NEW, at("Cellar"))], bottles: [] } }, "yes", { stock: { lots: [lot(1, 1, 4, OLD, at("Cellar")), lot(2, 1, 5, NEW, at("Cellar"))], bottles: [] } });
    expect(count.text).toContain("Only this one is left to choose from. Is it the one you counted?");
    expect([...delivery.chat.receives, ...count.chat.counts]).toEqual([]);
  });

  it("keeps to the wine it named when the page moves on", async () => {
    const page = (item: Identity): Entity => ({ kind: "wine", id: item.wineId });
    const data = { stock: { lots: [lot(1, 1, 4, OLD), lot(2, 1, 4, CHABLIS)], bottles: [] } };
    const chat = guidedConversation(data);
    expect((await chat.say("I counted 2.5 bottles of this", { entity: page(OLD) })).text).toContain("Nebbiolo");
    await chat.say("4", { entity: page(CHABLIS) });
    expect(chat.counts.map((count) => count.items)).toEqual([[sealed(1, 1, 4)]]);

    const cellar = guidedConversation(stock());
    await cellar.say(COUNT);
    expect((await cellar.say("Cellar", { entity: page(OLD) })).text).toContain("More than one matches.");
    expect(cellar.counts).toEqual([]);
  });
});

describe("a wine said over again", () => {
  it("brings its own vintage and size, and keeps the amount and the reference", async () => {
    const old = wine(6, "Beta", "Chablis", 2015);
    const { texts, receives } = await converse(["Receive 6 bottles of Nebbiolo 2015 ref INV-9", "Chablis", "2021"], list(OLD, CHABLIS, old));
    expect(texts[1]).toContain("More than one wine matches “chablis”.");
    expect(receives).toEqual([[packageId(CHABLIS), "6", "INV-9"]]);
  });

  it("takes the shown line sent back, and drops words that name no wine", async () => {
    const back = await converse(["Receive 6 bottles of Chablis 2015", "- Beta · Chablis · 2021 · 750 ml"], list(OLD, CHABLIS));
    expect(back.receives).toEqual([[packageId(CHABLIS), "6", "Ask Terroir"]]);
    expect((await converse(["Receive 6 bottles of Chablis 2015", "Change the music"], list(OLD, CHABLIS))).last).toContain(GUIDED_DEMO_HELP_TEXT);
  });

  it("never takes a reference from ordinary words", async () => {
    expect((await converse([`${RECEIVE} ref INV-99`, "the delivery was 2019"], list(OLD, NEW))).receives).toEqual([[packageId(OLD), "6", "INV-99"]]);
    expect((await converse([RECEIVE, "2019, invoice INV-7"], list(OLD, NEW))).receives).toEqual([[packageId(OLD), "6", "INV-7"]]);
  });
});

describe("a no to the wine shown", () => {
  const shown = async () => {
    const chat = guidedConversation(stock());
    await chat.say(COUNT);
    chat.data.stock = { lots: [lot(9, 5, 5, OLD, at("Back room")), lot(2, 1, 5, NEW, at("Cellar"))], bottles: [] };
    expect((await chat.say("2019")).text).toContain("This one wasn’t on the last list.");
    return chat;
  };

  it("takes another choice, and 'yes' then never means the refused one", async () => {
    const chat = await shown();
    const other = await chat.say("No, 2020");
    expect(other.text).toContain("2020");
    expect(other.text).not.toContain("2019");
    await chat.say("yes");
    expect(chat.counts.map((count) => count.items)).toEqual([[sealed(2, 1, 4)]]);
  });

  it("proposes nothing on a plain no", async () => {
    const chat = await shown();
    expect((await chat.say("no")).text).toContain("OK, no count was prepared.");
    expect(chat.counts).toEqual([]);
  });
});

describe("names with accents, marks and other scripts", () => {
  const ROTIE = wine(1, "Château d'Été", "Côte-Rôtie L’Ancien", 2019), KOSHU = wine(2, "東京", "甲州", 2021), LATER = wine(3, "Château d'Été", "Côte-Rôtie L’Ancien", 2020);
  it.each([
    [["Receive 2 cases of 甲州", "12"], KOSHU, "12"], [["Receive 2 cases of cote rotie", "2019", "12"], ROTIE, "12"],
    [["Receive 6 bottles of Côte-Rôtie", "- Château d'Été · Côte-Rôtie L’Ancien · 2020 · 750 ml"], LATER, "6"],
  ])("finds the wine again after %j", async (messages, item, amount) => {
    expect((await converse(messages, list(ROTIE, KOSHU, LATER))).receives).toEqual([[packageId(item), amount, "Ask Terroir"]]);
  });
});

describe("a list too long to show whole", () => {
  const many = Array.from({ length: 9 }, (_, n) => wine(n + 1, `Producer ${"ABCDEFGHI"[n]}`, "Nebbiolo", 2011 + n));
  const data = (): FakeData => ({ stock: { lots: many.map((item, n) => lot(n + 1, n + 1, 3, item, at(`Bin ${n + 1}`))), bottles: [] }, ...list(...many) });

  it("shows a wine it left out before anything is prepared, and still drops unrelated words", async () => {
    for (const first of [COUNT, RECEIVE]) {
      const { texts, counts, receives } = await converse([first, "Producer H"], data());
      expect(texts[1]).toContain("This one wasn’t on the last list.");
      expect([...counts, ...receives]).toEqual([]);
      expect((await converse([first, "Change the music"], data())).last).toContain(GUIDED_DEMO_HELP_TEXT);
    }
  });
});

describe("names told apart by one letter", () => {
  const A = wine(1, "Producer A", "Nebbiolo", 2019), B = wine(2, "Producer B", "Nebbiolo", 2019);
  it.each(["Producer B", "- Producer B · Nebbiolo · 2019 · 750 ml", "the one by Producer B please"])("reads %j", async (words) => {
    expect((await converse([RECEIVE, words], list(A, B))).receives).toEqual([[packageId(B), "6", "Ask Terroir"]]);
  });
});
