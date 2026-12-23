import { describe, expect, it } from "vitest";

import { bottle, catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse, guidedConversation } from "../demo-conversation.test-helper";
import { GUIDED_DEMO_HELP_TEXT } from "../index";

type Identity = ReturnType<typeof identity>;
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Identity> = {}) => identity(n, { producerName, wineName, vintageYear, ...more });
const OLD = wine(1, "Alpha", "Nebbiolo", 2019), NEW = wine(2, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(3, "Beta", "Chablis", 2021);
const at = (locationLabel: string) => ({ locationLabel });
const entry = (item: Identity, packageKind = "bottle") => ({ ...catalogEntry(Number(item.packageId.slice(-3)) - 200, item), packageKind });
const list = (...wines: Identity[]): FakeData => ({ catalog: wines.map((item) => entry(item)) });
const cans = (...wines: Identity[]): FakeData => ({ catalog: wines.map((item) => entry(item, "can")) });
/** One lot each, in the places given. */
const lots = (...held: [Identity, string][]): FakeData => ({ stock: { lots: held.map(([item, place], n) => lot(n + 1, n + 1, 5, item, at(place))), bottles: [] } });
const opened = (...held: Identity[]): FakeData => ({ stock: { lots: held.map((item, n) => lot(n + 1, n + 1, 5, item)), bottles: held.map((item, n) => bottle(n + 1, n + 1, n + 1, "open", 450, item)) } });
const sealed = (n: number, countedPackages: number) => ({ kind: "sealed", lotId: id(300 + n), custodyLocationId: id(400 + n), countedPackages });
const left = (n: number, countedRemainingMl: number) => ({ kind: "bottle", bottleId: id(500 + n), countedRemainingMl });
const got = (item: Identity, amount: string, ref = "Ask Terroir") => [item.packageId, amount, ref];

const COUNT = "I counted 4 bottles of Nebbiolo";
const RECEIVE = "Receive 6 bottles of Nebbiolo";
const BOTH = () => lots([OLD, "Cellar"], [NEW, "Bar"]);
/** The question that shows one wine and waits for a yes. */
const ASKED_COUNT = "Is it the one you counted?";
const ASKED_RECEIVE = "Is it the one that arrived?";

describe("a size said about a delivery", () => {
  it.each(["we got 750 ml of the 2019", "received 750 ml of 2019", "I received 750 ml of the 2019"])("never takes %j for a number of bottles", async (words) => {
    expect((await converse([RECEIVE, words], list(OLD, NEW))).receives).toEqual([got(OLD, "6")]);
  });

  it("asks when the size is not listed, and keeps the amount", async () => {
    const { texts, receives } = await converse([RECEIVE, "received 375 ml of 2019", "2019"], list(OLD, NEW));
    expect(texts[1]).toContain("Nothing there fits that answer.");
    expect(receives).toEqual([got(OLD, "6")]);
    expect((await converse([RECEIVE, "I received 750 ml", "2019"], list(OLD, NEW))).receives).toEqual([got(OLD, "6")]);
  });
});

describe("the container said with an amount", () => {
  it("drops the amount of an answer that was not used", async () => {
    const { texts, receives } = await converse([RECEIVE, "12 cans", "2019"], list(OLD, NEW));
    expect(texts[1]).toContain("Nothing there fits that answer.");
    expect(receives).toEqual([got(OLD, "6")]);
  });

  it("shows the wine first when it comes in another container", async () => {
    const zero = await converse(["Receive 0 cases of Chablis", "12 cans", "yes"], list(CHABLIS));
    expect(zero.texts[1]).toContain(ASKED_RECEIVE);
    expect(zero.receives).toEqual([got(CHABLIS, "12")]);
    const bottles = await converse(["Receive 2 cases of Nebbiolo", "12 bottles of the 2019"], cans(OLD, NEW));
    expect(bottles.receives).toEqual([]);
    const pasted = await converse([RECEIVE, "- Alpha · Nebbiolo · 2019 · 750 ml (can)", "yes"], cans(OLD, NEW));
    expect(pasted.texts[1]).toContain(ASKED_RECEIVE);
    expect(pasted.receives).toEqual([got(OLD, "6")]);
  });

  it("does not take an amount alone for a yes", async () => {
    const { texts, receives } = await converse(["Receive 6 bottles of Nebbiolo", "2018", "it was 12 bottles", "2019"], list(OLD, NEW));
    expect(texts[2]).toContain("Which one arrived?");
    expect(receives).toEqual([got(OLD, "12")]);
  });
});

describe("a delivery said while a count is open", () => {
  it.each([["I counted 4.5 bottles of Chablis", "I received 12 bottles"], [COUNT, "just received 6 bottles of the 2019"], [COUNT, "6 bottles of the 2019 arrived"], [COUNT, "we got 6 bottles of the 2019"]])(
    "%j then %j never becomes a count", async (first, second) => {
      const { counts, receives } = await converse([first, second], { ...lots([OLD, "Cellar"], [NEW, "Bar"], [CHABLIS, "Bin A"]), ...list(OLD, NEW, CHABLIS) });
      expect([...counts, ...receives]).toEqual([]);
    });

  it("asks which wine arrived when none is named", async () => {
    for (const words of ["I received 12 bottles", "just received 6 bottles of the 2019", "Receive 2 bottles of this"]) {
      const { last, reads } = await converse([words], list(OLD, NEW));
      expect(last, words).toContain("Say which wine arrived");
      expect(reads, words).toEqual([[]]);
    }
  });
});

describe("a number said as a word", () => {
  it.each(["one bottle of the 2019", "just one bottle, the 2019", "only one bottle of the 2019"])("reads %j as 1", async (words) => {
    expect((await converse([COUNT, words], BOTH())).counts).toEqual([[sealed(1, 1)]]);
    expect((await converse([RECEIVE, words], list(OLD, NEW))).receives).toEqual([got(OLD, "1")]);
  });

  it.each(["just one, the 2019", "one of the 2019", "a bottle of the 2019", "no bottles of the 2019"])("asks what %j means, and keeps the amount", async (words) => {
    const { texts, counts } = await converse([COUNT, words, "2019"], BOTH());
    expect(texts[1]).toContain("wasn’t used");
    expect(counts).toEqual([[sealed(1, 4)]]);
  });

  it.each(["the 2019 one", "that one from 2019", "the 2019s", "the one bottle from 2019"])("still reads %j as a choice", async (words) => {
    expect((await converse([COUNT, words], BOTH())).counts).toEqual([[sealed(1, 4)]]);
  });
});

describe("a wine said no to", () => {
  it.each(["not that 2019", "wrong 2019", "not the 2019", "all but the 2019", "anything except the 2019"])("%j never picks that wine", async (words) => {
    const { texts, counts } = await converse([COUNT, words, "yes"], BOTH());
    expect(texts[1]).toContain(ASKED_COUNT);
    expect(texts[1]).not.toContain("2019");
    expect(counts).toEqual([[sealed(2, 4)]]);
    expect((await converse([RECEIVE, words, "yes"], list(OLD, NEW))).receives).toEqual([got(NEW, "6")]);
  });

  it("asks again while more than one is left", async () => {
    const { texts, counts } = await converse([COUNT, "not the 2019", "2021"], lots([OLD, "Cellar"], [NEW, "Bar"], [wine(4, "Alpha", "Nebbiolo", 2021), "Bin A"]));
    expect(texts[1]).toContain("Which one did you count?");
    expect(texts[1]).not.toContain("2019");
    expect(counts).toEqual([[sealed(3, 4)]]);
  });

  const shown = async () => {
    const chat = guidedConversation(BOTH());
    await chat.say(COUNT);
    chat.data.stock = { lots: [lot(9, 5, 5, OLD, at("Back room"))], bottles: [] };
    expect((await chat.say("2019")).text).toContain(ASKED_COUNT);
    return chat;
  };

  it.each(["No, Nebbiolo", "no, the 2019", "No, it was the Alpha"])("shows it again for a plain yes when %j still fits it", async (words) => {
    const chat = await shown();
    expect((await chat.say(words)).text).toContain(`You said no to this one, but your answer fits it. ${ASKED_COUNT}`);
    expect(chat.counts).toEqual([]);
    await chat.say("yes");
    expect(chat.counts).toHaveLength(1);
  });

  it("takes a corrected amount without taking the no for a refusal", async () => {
    const chat = await shown();
    expect((await chat.say("No, it was 6 bottles")).text).toContain(ASKED_COUNT);
    expect(chat.counts).toEqual([]);
    await chat.say("yes");
    expect(chat.counts[0].items).toMatchObject([{ countedPackages: 6 }]);
  });

  it("offers what else there is after 'not that one'", async () => {
    const chat = await shown();
    expect((await chat.say("not that one")).text).toContain("Nothing else here matches that");
    expect(chat.counts).toEqual([]);
  });
});

describe("a count said again in other words", () => {
  const withChablis = (year: number) => lots([OLD, "Cellar"], [NEW, "Cellar"], [wine(3, "Beta", "Chablis", year), "Cellar"]);
  it.each(["count 4 of the 2021", "I just counted 4 of the 2021", "we have counted only 4 of the 2021", "exact count 4 of the 2021"])("keeps %j to the wine named before it", async (words) => {
    const { last, counts } = await converse([COUNT, words], withChablis(2021));
    expect(last).toContain("Nothing there fits that answer.");
    expect(counts).toEqual([]);
  });

  it("asks when the unit is another one, and never looks through all stock", async () => {
    const data = opened(wine(1, "Alpha", "Nebbiolo", 2020), wine(2, "Alpha", "Nebbiolo", 2021), wine(3, "Beta", "Chablis", 2019));
    const inMl = await converse([COUNT, "I counted 200 ml of the 2019"], data);
    expect(inMl.last).toContain("You’re counting sealed bottles");
    expect(inMl.last).not.toContain("Chablis");
    const inBottles = await converse(["I counted 300 ml of Nebbiolo", "I counted 300 of the 2019", "I counted 200 ml of the 2020"], data);
    expect(inBottles.texts[1]).toContain("You’re counting what’s left in an open bottle");
    expect(inBottles.counts).toEqual([[left(1, 200)]]);
    expect(inMl.counts).toEqual([]);
  });
});

describe("a new count while one is open", () => {
  it("starts over for the wine on the page, and stays with it", async () => {
    const chat = guidedConversation(lots([OLD, "Cellar"], [NEW, "Bar"], [CHABLIS, "Cellar"], [CHABLIS, "Bar"]));
    const entity = { kind: "wine" as const, id: CHABLIS.wineId };
    await chat.say("I counted 4.5 bottles of Nebbiolo", { entity });
    const asked = await chat.say("I counted 2 bottles of this", { entity });
    expect(asked.text).toContain("Chablis");
    expect(asked.text).not.toContain("Nebbiolo");
    await chat.say("the bar");
    expect(chat.counts.map((count) => count.items)).toEqual([[sealed(4, 2)]]);
  });

  it("counts a wine called Bin 389, and not a place", async () => {
    const data = lots([OLD, "Cellar"], [NEW, "Bar"], [wine(4, "Gamma", "Bin 389", 2018), "Cellar"]);
    expect((await converse([COUNT, "I counted 3 bottles of Bin 389"], data)).counts).toEqual([[sealed(3, 3)]]);
  });
});

describe("a place that was said", () => {
  const barrels = () => lots([OLD, "Barrel Room"], [NEW, "Barrel Room"]);
  const INEXACT = `No place here has exactly the name you said. ${ASKED_COUNT}`;
  it("is never swapped for another without a yes", async () => {
    const listed = await converse([`${COUNT} in the bar`, "2019", "yes"], barrels());
    expect(listed.texts[1]).toContain(INEXACT);
    expect(listed.counts).toEqual([[sealed(1, 4)]]);
    const amount = await converse(["I counted 4.5 bottles of Nebbiolo in the bar", "4", "2019", "yes"], barrels());
    expect(amount.texts[2]).toContain(INEXACT);
    expect(amount.counts).toEqual([[sealed(1, 4)]]);
    const single = await converse(["I counted 4.5 bottles of Nebbiolo in the bar", "4", "yes"], lots([OLD, "Barrel Room"]));
    expect(single.texts[1]).toContain(INEXACT);
    expect(single.counts).toEqual([[sealed(1, 4)]]);
  });

  it("is never matched to a producer", async () => {
    const { last, counts } = await converse([COUNT, "in the garden"], lots([wine(1, "Garden", "Nebbiolo", 2019), "Cellar"], [NEW, "Bar"]));
    expect(last).toContain("Nothing there fits that answer.");
    expect(counts).toEqual([]);
  });

  it("can be another place than the one shown", async () => {
    const { texts, counts } = await converse([`${COUNT} in the bar`, "No, Mezzanine", "yes"], lots([OLD, "Barrel Room"], [NEW, "Mezzanine"]));
    expect(texts[0]).toContain(INEXACT);
    expect(texts[1]).toContain("Mezzanine");
    expect(texts[1]).not.toContain("Barrel");
    expect(counts).toEqual([[sealed(2, 4)]]);
    expect((await converse([`${COUNT} in the bar`, "Change the music"], lots([OLD, "Barrel Room"]))).last).toContain(GUIDED_DEMO_HELP_TEXT);
  });

  it("can turn out to be another vintage or another wine", async () => {
    const stock = lots([OLD, "Barrel Room"], [NEW, "Mezzanine"], [CHABLIS, "Mezzanine"]);
    for (const [answer, shown, n] of [["No, 2020", "2020", 2], ["No, Chablis", "Chablis", 3]] as const) {
      const { texts, counts } = await converse([`${COUNT} in the bar`, answer, "yes"], stock);
      expect(texts[1], answer).toContain(`This one wasn’t on the last list. ${ASKED_COUNT}`);
      expect(texts[1], answer).toContain(shown);
      expect(counts, answer).toEqual([[sealed(n, 4)]]);
    }
  });

  it("is not confirmed by yes and no at once", async () => {
    expect((await converse([`${COUNT} in the bar`, "yes no"], lots([OLD, "Barrel Room"]))).counts).toEqual([]);
  });

  it("reads 'in a cellar' as the cellar", async () => {
    expect((await converse([COUNT, "in a cellar"], BOTH())).counts).toEqual([[sealed(1, 4)]]);
  });
});

describe("the same wine name said again", () => {
  it.each(["Receive 6 bottles of Chablis 2018", "Receive 6 bottles of Chablis 1500 ml", "Receive 6 cans of Chablis"])("keeps what else was asked for in %j", async (first) => {
    for (const words of ["Chablis", "No, Chablis"]) {
      const { texts, receives } = await converse([first, words, "yes"], list(CHABLIS));
      expect(texts[1], words).toContain(ASKED_RECEIVE);
      expect(receives, words).toEqual([got(CHABLIS, "6")]);
    }
  });
});

describe("a producer that isn't listed", () => {
  it("is not taken for another one", async () => {
    const { last, receives } = await converse([RECEIVE, "Producer A"], list(wine(1, "Producer B", "Nebbiolo", 2019), NEW));
    expect(last).toContain("Nothing there fits that answer.");
    expect(receives).toEqual([]);
  });

  it("still ignores letters that carry nothing", async () => {
    for (const words of ["it's the 2019", "I'd say a 2019", "I think it's Alpha's 2019"]) {
      expect((await converse([RECEIVE, words], list(OLD, NEW))).receives, words).toEqual([got(OLD, "6")]);
    }
  });
});

describe("a second match added between messages", () => {
  it("is listed with the first", async () => {
    const count = guidedConversation(lots([OLD, "Rack 2"], [NEW, "Rack 12"]));
    await count.say(COUNT);
    count.data.stock = lots([OLD, "Rack 2"], [NEW, "Rack 12"], [OLD, "Rack 3"]).stock;
    expect((await count.say("2019")).text).toMatch(/Which one did you count\?[^]*Rack 2[^]*Rack 3/);
    expect(count.counts).toEqual([]);
    await count.say("Rack 3");
    expect(count.counts.map((sent) => sent.items)).toEqual([[sealed(3, 4)]]);

    const receive = guidedConversation(list(OLD, NEW));
    await receive.say(RECEIVE);
    receive.data.catalog = list(OLD, NEW, wine(5, "Gamma", "Nebbiolo", 2019)).catalog;
    expect((await receive.say("2019")).text).toMatch(/Which one arrived\?[^]*Alpha[^]*Gamma/);
    expect(receive.receives).toEqual([]);
  });
});

describe("a yes", () => {
  it("counts only after the reply asked for one", async () => {
    const cases = await converse(["Receive 2 cases of Chablis", "12 bottles of the 2020", "yes", "12"], list(CHABLIS));
    expect(cases.texts[1]).toContain(`Nothing there fits that answer. ${ASKED_RECEIVE}`);
    expect(cases.texts[2]).toContain("so say how many bottles arrived");
    expect(cases.receives).toEqual([got(CHABLIS, "12")]);

    const chat = guidedConversation(BOTH());
    await chat.say(COUNT);
    chat.data.stock = lots([NEW, "Cellar"]).stock;
    expect((await chat.say("2019")).text).toContain(`Nothing there fits that answer. ${ASKED_COUNT}`);
    expect(chat.counts).toEqual([]);
  });

  it("holds while the amount is still being asked for", async () => {
    const undated = identity(4, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: null, vintageKind: "unknown" });
    const { texts, receives } = await converse(["Receive 2 cases of Nebbiolo 2019", "yes", "12"], list(undated));
    expect(texts[1]).toContain("so say how many bottles arrived");
    expect(receives).toEqual([got(undated, "12")]);
  });
});

describe("a wine that only partly matches", () => {
  it.each([["Receive 6 bottles of Nebbiolo Riserva", [OLD, NEW]], ["Receive 6 bottles of Alpha Nebbiolo", [wine(1, "Gamma", "Nebbiolo", 2019), wine(2, "Gamma", "Nebbiolo", 2020)]]] as const)("says so after %j, and shows it for a yes", async (first, wines) => {
    const { texts, receives } = await converse([first, "2019", "yes"], list(...wines));
    expect(texts[0]).toContain("exactly. These are the closest. Which one arrived?");
    expect(texts[1]).toContain(ASKED_RECEIVE);
    expect(receives).toEqual([got(wines[0], "6")]);
  });
});

describe("a year inside a wine's name", () => {
  it.each([[2020, {}], [null, { vintageYear: null, vintageKind: "unknown" as const }]])("is not its vintage (recorded: %s)", async (_, more) => {
    const named = wine(1, "Alpha", "Nebbiolo 2019", 2020, more);
    const { texts, receives } = await converse([RECEIVE, "2019", "yes"], list(named, NEW));
    expect(texts[1]).toContain(`That year is in its name, but isn’t its recorded vintage. ${ASKED_RECEIVE}`);
    expect(receives).toEqual([got(named, "6")]);
  });
});

describe("what is left in an open bottle", () => {
  it("takes a new amount that is also a bottle size, or asks", async () => {
    const said = await converse(["I counted 200 ml of Nebbiolo", "it was 750 ml of the 2019"], opened(OLD, NEW));
    expect(said.counts).toEqual([[left(1, 750)]]);
    for (const words of ["750 ml of the 2019", "2019, 750 ml"]) {
      const { texts, counts } = await converse(["I counted 200 ml of Nebbiolo", words], opened(OLD, NEW));
      expect(texts[1], words).toContain("That number could be");
      expect(counts, words).toEqual([]);
    }
  });

  it.each(["the open 2019", "open bottle 2019"])("is not mixed up with sealed bottles by %j", async (words) => {
    const { last, counts } = await converse([COUNT, words], opened(OLD, NEW));
    expect(last).toContain("You’re counting sealed bottles");
    expect(counts).toEqual([]);
  });

  it("takes any question mark for a question", async () => {
    const { last, counts } = await converse([COUNT, "2019 open? Thanks"], opened(OLD, NEW));
    expect(last).not.toContain("Which one did you count?");
    expect(counts).toEqual([]);
  });
});

describe("an answer about the amount", () => {
  it.each([["12 bottles please", "12"], ["12, thanks", "12"], ["12 bottles in total, thank you", "12"], ["one bottle please", "1"]])("takes %j", async (words, amount) => {
    expect((await converse(["Receive 2 cases of Chablis", words], list(CHABLIS))).receives).toEqual([got(CHABLIS, amount)]);
  });

  it("takes it for a count too", async () => {
    for (const words of ["4 please", "4 bottles please"]) expect((await converse(["I counted 4.5 bottles of Chablis", words], lots([CHABLIS, "Bar"]))).counts, words).toEqual([[sealed(1, 4)]]);
  });

  it("asks again for a number it can't use", async () => {
    const { texts, receives } = await converse(["Receive 2 cases of Chablis", "12 or 13 bottles", "12"], list(CHABLIS));
    expect(texts[1]).toContain("so say how many bottles arrived");
    expect(receives).toEqual([got(CHABLIS, "12")]);
  });

  it("keeps the reference given with it", async () => {
    expect((await converse(["Receive 2 cases of Chablis", "12 bottles, ref INV-99"], list(CHABLIS))).receives).toEqual([got(CHABLIS, "12", "INV-99")]);
  });
});

describe("another choice after a wine was shown", () => {
  it("searches again with the new vintage", async () => {
    const undated = identity(1, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: null, vintageKind: "unknown" });
    const dated = { ...undated, packageId: id(202), vintageKind: "year" as const, vintageYear: 2020 };
    const { texts, receives } = await converse(["Receive 6 bottles of Nebbiolo 2019", "No, 2020", "yes"], list(undated, dated));
    expect(texts[1]).toMatch(/Is it the one that arrived\?[^]*2020/);
    expect(receives).toEqual([got(dated, "6")]);
  });
});

describe("a wine list too long to read whole", () => {
  it.each(["2019", "Alpha 2019", "- Alpha · Nebbiolo · 2019 · 750 ml"])("points to the Receive page when %j doesn't narrow it", async (words) => {
    const { texts, receives } = await converse([RECEIVE, words], list(OLD, NEW), { maxRows: 1 });
    expect(texts[0]).toContain("2 wines match that. Which one arrived?");
    expect(texts[1]).toContain("Record this one on the Receive page.");
    expect(receives).toEqual([]);
  });
});

describe("a container on its own", () => {
  it("reads 'can' as the can", async () => {
    const can = wine(4, "Alpha", "Nebbiolo", 2019, { volumeMl: 250 });
    const { last } = await converse(["Receive 6 of Nebbiolo", "can"], { catalog: [entry(OLD), entry(can, "can")] });
    expect(last).not.toContain(GUIDED_DEMO_HELP_TEXT);
    expect((await converse(["Receive 6 of Nebbiolo", "can"], { catalog: [entry(OLD), entry(can, "can")] })).receives).toEqual([got(can, "6")]);
  });
});

describe("a name outside a-z", () => {
  const KOSHU = wine(5, "東京", "甲州", 2021);
  it("is not counted as another wine", async () => {
    expect((await converse(["I counted 4 bottles of 甲州"], lots([CHABLIS, "Bar"]))).counts).toEqual([]);
    expect((await converse(["I counted 4 bottles of 甲州"], lots([CHABLIS, "Bar"], [KOSHU, "Bar"]))).counts).toEqual([[sealed(2, 4)]]);
  });
});

describe("another wine named after one was shown for a delivery", () => {
  it("starts over with that wine, keeps the amount and leaves the first vintage behind", async () => {
    const { texts, receives } = await converse(["Receive 6 bottles of Chablis 2018", "Chablis", "No, Nebbiolo"], list(CHABLIS, OLD));
    expect(texts[1]).toContain(ASKED_RECEIVE);
    expect(receives).toEqual([got(OLD, "6")]);
  });
});
