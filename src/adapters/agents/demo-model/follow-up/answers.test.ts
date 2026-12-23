import { describe, expect, it } from "vitest";
import { catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { GUIDED_DEMO_HELP_TEXT } from "../index";
type Identity = ReturnType<typeof identity>;
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Identity> = {}) => identity(n, { producerName, wineName, vintageYear, ...more });
const OLD = wine(1, "Alpha", "Nebbiolo", 2019), NEW = wine(2, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(3, "Beta", "Chablis", 2021);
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
const stock = (): FakeData => ({ stock: { lots: [lot(1, 1, 4, OLD, at("Cellar")), lot(2, 1, 5, NEW, at("Cellar")), lot(3, 2, 5, NEW, at("Bin A"))], bottles: [] } });

describe("a message that is not an answer", () => {
  const all = () => ({ ...stock(), ...list(OLD, NEW, CHABLIS) });
  it.each(["Is 2019 open?", "Is the 2019 open?", "stock?", "Change the music", "Latest delivery?", "was it 2019", "does 2019 taste good", "open the 2019"])("drops the request on %j", async (words) => {
    for (const first of [COUNT, RECEIVE]) {
      const { texts, counts, receives } = await converse([first, words, "1"], all());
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

  it("still finds a wine whose own name holds 'at', and shows it first", async () => {
    const data = { stock: { lots: [lot(1, 1, 4, wine(1, "Alpha", "Meadow at Dawn", 2019), at("Cellar"))], bottles: [] } };
    expect((await converse(["I counted 4 bottles of Meadow at Dawn", "yes"], data)).counts).toEqual([[sealed(1, 1, 4)]]);
  });
});

describe("names with accents, marks and other scripts", () => {
  const ROTIE = wine(1, "Château d'Été", "Côte-Rôtie L’Ancien", 2019), KOSHU = wine(2, "東京", "甲州", 2021), LATER = wine(3, "Château d'Été", "Côte-Rôtie L’Ancien", 2020);
  it.each([
    [["Receive 2 cases of 甲州", "12"], KOSHU, "12"],
    [["Receive 6 bottles of Côte-Rôtie", "- Château d'Été · Côte-Rôtie L’Ancien · 2020 · 750 ml"], LATER, "6"],
  ])("finds the wine again after %j", async (messages, item, amount) => {
    expect((await converse(messages, list(ROTIE, KOSHU, LATER))).receives).toEqual([[packageId(item), amount, "Ask Terroir"]]);
  });
});

describe("names told apart by one letter", () => {
  const A = wine(1, "Producer A", "Nebbiolo", 2019), B = wine(2, "Producer B", "Nebbiolo", 2019);
  it.each(["- Producer B · Nebbiolo · 2019 · 750 ml"])("reads %j", async (words) => {
    expect((await converse([RECEIVE, words], list(A, B))).receives).toEqual([[packageId(B), "6", "Ask Terroir"]]);
  });
});
