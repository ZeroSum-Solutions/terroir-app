import { describe, expect, it } from "vitest";

import { bottle, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import type { StockedWine } from "@/domains/agents/tools";
import { converse } from "../demo-conversation.test-helper";

const wine = (n: number, producerName: string, wineName: string, more: { vintageYear?: number; volumeMl?: number; packageKind?: string } = {}): StockedWine => {
  const { packageKind, ...held } = more;
  return { ...identity(n, { producerName, wineName, vintageYear: 2019, ...held }), ...(packageKind ? { packageKind } : {}) };
};
/** Each wine in its own delivery, at a place of its own. */
const stock = (...held: [StockedWine, string][]): FakeData => ({ stock: { lots: held.map(([item, locationLabel], at) => lot(at + 1, at + 1, 9, item, { locationLabel })), bottles: [] } });
const poured = (producer: string, name: string): FakeData => {
  const item = wine(1, producer, name), at = { locationLabel: "Bar" };
  return { stock: { lots: [lot(1, 1, 1, item, at)], bottles: [bottle(1, 1, 1, "open", 450, item, at)] } };
};
const sealed = (n: number, countedPackages = 4) => [{ kind: "sealed", lotId: id(300 + n), custodyLocationId: id(400 + n), countedPackages }];
const left = [{ kind: "bottle", bottleId: id(501), countedRemainingMl: 300 }];
const count = async (words: string, data: FakeData) => (await converse([words], data)).counts;
/** Prepared only after a yes, with the reason given. */
async function asksThenCounts(words: string[], data: FakeData, why: RegExp, expected: unknown) {
  const { counts, last } = await converse(words, data);
  expect(counts, last).toEqual([]);
  expect(last).toMatch(why);
  expect((await converse([...words, "yes"], data)).counts).toEqual([expected]);
}

describe("“magnum” said as a size", () => {
  const small = wine(1, "Alpha", "Magnum Red"), big = wine(2, "Beta", "Red", { volumeMl: 1500 });
  const both = () => stock([small, "Cellar"], [big, "Bar"]);
  it.each(["I counted 4 magnums", "I counted 4 magnums in the bar", "I counted 4 sealed magnums"])("is only ever a 1500 ml bottle: %j", async (words) => {
    await asksThenCounts([words], both(), /^You didn’t name a wine\..*\n- Beta · Red/, sealed(2));
  });
  it.each(["I counted 4 magnums of Red", "I counted 4 magnum bottles of Red", "I counted 4 Red magnums", "I counted 4 Red magnum bottles", "I counted 4 magnum of Red"])("goes past a 750 ml wine called Magnum: %j", async (words) => {
    expect(await count(words, both())).toEqual([sealed(2)]);
  });
  it.each(["I counted 4 magnums", "I counted 4 magnums of Red", "I counted 4 Red magnums", "I counted 4 magnums of Magnum Red", "I counted 4 magnums of Red 750 ml"])("finds nothing when only the 750 ml wine is here: %j", async (words) => {
    const { counts, last } = await converse([words], stock([small, "Cellar"]));
    expect(counts).toEqual([]); expect(last).toMatch(/^No sealed stock here matches that/);
  });
  it.each(["I counted 4 magnum", "I counted 4 sealed magnum", "I counted 4 Magnum in the cellar"])("asks when it was said alone, and could be either: %j", async (words) => {
    await asksThenCounts([words], stock([small, "Cellar"]), /^“Magnum” is in its name, but it isn’t a 1,500 ml bottle\./, sealed(1));
    const { counts, last } = await converse([words], stock([small, "Cellar"], [big, "Cellar"]));
    expect(counts).toEqual([]); expect(last).toMatch(/^More than one matches/); expect(last).toContain("Alpha · Magnum Red"); expect(last).toContain("Beta · Red");
    await asksThenCounts([words], stock([big, "Cellar"]), /^You didn’t name a wine/, sealed(1));
  });
  it("asks when it stands apart from the word it has in the name", async () => {
    await asksThenCounts(["I counted 4 bottles of Red magnum"], stock([small, "Cellar"]), /^“Magnum” is in its name, but it isn’t a 1,500 ml bottle\./, sealed(1));
    await asksThenCounts(["I counted 4 bottles of Red magnum", "the bar"], stock([small, "Cellar"], [small, "Bar"]), /^“Magnum” is in its name/, sealed(2));
  });
  it("asks which when a name and a size both fit", async () => {
    expect((await converse(["I counted 4 bottles of Magnum"], both())).last).toMatch(/^More than one matches/);
    expect(await count("I counted 4 bottles of Magnum", stock([small, "Cellar"]))).toEqual([sealed(1)]);
  });
  it("is a size in an answer too, when many are said", async () => {
    const reds = stock([small, "Bar"], [big, "Cellar"]);
    expect((await converse(["I counted 4 bottles of Red", "the magnums"], reds)).counts).toEqual([sealed(2)]);
  });
});

describe("“open” in another wine’s name", () => {
  const road = wine(1, "Open Road", "Chablis"), other = wine(2, "Alpha", "Open Chablis");
  const data = () => stock([road, "Bar"], [other, "Cellar"]);
  it("never makes a sealed count of open bottles", async () => {
    const { counts, last } = await converse(["I counted 2 open Chablis in Bar"], data());
    expect(counts).toEqual([]); expect(last).toMatch(/^An open bottle is counted by what’s left in it/);
    await asksThenCounts(["I counted 2 open Chablis"], data(), /^“Open” is in its name, but it can also say.*\n- Alpha · Open Chablis/, sealed(2, 2));
    expect((await converse(["I counted 2 open Chablis", "the bar"], data())).counts).toEqual([]);
  });
  it("still counts the wine that has the name", async () => {
    expect(await count("I counted 2 bottles of Open Chablis in the cellar", data())).toEqual([sealed(2, 2)]);
    expect(await count("I counted 2 bottles of Open Road Chablis", data())).toEqual([sealed(1, 2)]);
  });
  it("asks about a wine called just that", async () => {
    await asksThenCounts(["I counted 4 bottles of Open"], stock([wine(1, "Alpha", "Open"), "Bar"]), /^“Open” is in its name, but it can also say the bottles were opened\./, sealed(1));
    expect(await count("I counted 4 bottles of Alpha Open", stock([wine(1, "Alpha", "Open"), "Bar"]))).toEqual([sealed(1)]);
    expect((await converse(["I counted 4 bottles of Open"], stock([wine(1, "Alpha", "Chablis"), "Bar"]))).last).toMatch(/^An open bottle is counted/);
  });
});

describe("“left” at the end of a wine", () => {
  const right = wine(1, "Alpha", "Turn Right"), WHY = /^“Left” or “remaining” isn’t in its name\./;
  it.each(["I counted 4 bottles of Turn Left, 750 ml", "I counted 4 bottles of Turn Left", "I counted 4 bottles of Turn Left in the bar"])("is not dropped without a yes: %j", async (words) => {
    await asksThenCounts([words], stock([right, "Bar"]), WHY, sealed(1));
  });
  it.each(["I counted 4 bottles of Red Left 750 ml", "I counted 4 bottles of Red Left", "I counted 4 bottles of Red Left in the bar"])("is the name when a wine here has it: %j", async (words) => {
    expect(await count(words, stock([wine(1, "Alpha", "Red"), "Bar"], [wine(2, "Alpha", "Red Left"), "Bar"]))).toEqual([sealed(2)]);
  });
  it("is still asked about once a place is given", async () => {
    await asksThenCounts(["I counted 4 bottles of Turn Left", "the bar"], stock([right, "Cellar"], [right, "Bar"]), WHY, sealed(2));
    expect((await converse(["I counted 4 bottles of Turn Left", "Turn Right in the bar"], stock([right, "Cellar"], [right, "Bar"]))).counts).toEqual([sealed(2)]);
  });
  it("does not hide the wine in the place that was said", async () => {
    await asksThenCounts(["I counted 4 bottles of Red left in the bar"], stock([wine(1, "Alpha", "Red"), "Bar"], [wine(2, "Alpha", "Red Left"), "Cellar"]), WHY, sealed(1));
  });
  it.each(["I counted 4 Turn bottles left", "I counted 4 bottles of Turn Right 2019 left", "I counted 4 bottles of Turn Right 750 ml remaining"])("is no name after a container, a year or a size: %j", async (words) => {
    expect(await count(words, stock([right, "Bar"]))).toEqual([sealed(1)]);
  });
});

describe("“a” before a poured wine", () => {
  it.each([["a Barbera", "Vale", "Barbera d’Alba"], ["a Barbera d’Alba", "Vale", "Barbera d’Alba"], ["a Chablis", "A Mano", "Chablis"], ["a Nebbiolo", "Vale", "Nebbiolo Block B"]])("is an article in %j", async (said, producer, name) => {
    expect(await count(`I counted 300 ml of ${said}`, poured(producer, name))).toEqual([left]);
  });
  it("asks when the name has another letter in that very spot", async () => {
    await asksThenCounts(["I counted 300 ml of a Cuvée"], poured("Alpha", "B Cuvée"), /^The single letter in its name isn’t the one you said\./, left);
  });
});

describe("a single letter that stands apart from its word", () => {
  it("is asked about when the name has it elsewhere", async () => {
    await asksThenCounts(["I counted 4 bottles of Alpha A"], stock([wine(1, "Alpha", "Cuvée A"), "Bar"], [wine(2, "Alpha", "Cuvée B"), "Bar"]), /^The single letter you said is somewhere else in its name\./, sealed(1));
  });
  it.each(["I counted 4 bottles of D'Arden's", "I counted 4 bottles of D’Arden", "I counted 4 bottles of D'Arden's Shiraz"])("is not the “s” that says whose it is: %j", async (words) => {
    expect(await count(words, stock([wine(1, "d’Arden", "Shiraz"), "Bar"]))).toEqual([sealed(1)]);
  });
});

describe("every doubt about one wine", () => {
  const named = wine(1, "Alpha", "Nebbiolo 2019", { vintageYear: 2020 }), data = () => stock([named, "Cellar"], [named, "Bar"]);
  it("is settled on its own", async () => {
    await asksThenCounts(["I counted 4 bottles of Neb 2019", "Nebbiolo in the bar"], data(), /^That year is in its name/, sealed(2));
    expect((await converse(["I counted 4 bottles of Neb 2019", "the 2020 Nebbiolo in the bar"], data())).counts).toEqual([sealed(2)]);
    expect((await converse(["I counted 4 bottles of Neb 2019", "the 2020 in the bar"], data())).last).toMatch(/^This is only part of a name/);
  });
  it("holds a bare number beside half a name", async () => {
    const twice = stock([wine(1, "Alpha", "Nebbiolo"), "Cellar"], [wine(1, "Alpha", "Nebbiolo"), "Bar"]);
    await asksThenCounts(["I counted 4 Neb 750", "Nebbiolo in the bar"], twice, /^That number isn’t in its name/, sealed(2));
  });
});

describe("bottles said where only cans and kegs are", () => {
  const spritz = (n: number, packageKind: string) => wine(n, "Alpha", "Spritz", { volumeMl: 250, packageKind });
  const data = () => stock([spritz(1, "can"), "Cellar"], [spritz(2, "keg"), "Bar"]);
  it("asks for packages, and shows the keg for a yes", async () => {
    const { texts } = await converse(["I counted 2 cases of Spritz"], data());
    expect(texts[0]).toMatch(/^Give a whole number for sealed packages, from 0 to 1,000\./);
    await asksThenCounts(["I counted 2 cases of Spritz", "24 bottles in the bar"], data(), /^This one differs from the vintage, size or container/, sealed(2, 24));
    await asksThenCounts(["I counted 4 kegs of Spritz", "the bottles in the bar"], stock([spritz(1, "keg"), "Cellar"], [spritz(2, "keg"), "Bar"]), /^This one differs/, sealed(2));
  });
  it("takes the amount in packages, cans or kegs", async () => {
    expect((await converse(["I counted 2 cases of Spritz", "24 packages", "the bar"], data())).counts).toEqual([sealed(2, 24)]);
    expect((await converse(["I counted 2 cases of Spritz", "24 kegs"], data())).counts).toEqual([sealed(2, 24)]);
    expect((await converse(["I counted 2 cases of Spritz", "24 bottles"], data())).last).toMatch(/^Give a whole number for sealed packages/);
  });
});

describe("a place called Bin I", () => {
  const data = () => stock([wine(1, "Alpha", "Nebbiolo"), "Bin I"], [wine(1, "Alpha", "Nebbiolo"), "Bin 2"]);
  it.each(["At Bin I I counted 4 bottles of Nebbiolo", "At Bin I, I counted 4 bottles of Nebbiolo", "In Bin I we've just counted 4 bottles of Nebbiolo", "At Bin I, counted 4 bottles of Nebbiolo"])("is read when it is said first: %j", async (words) => {
    expect(await count(words, data())).toEqual([sealed(1)]);
  });
  it.each(["At Bin I I never counted 4 bottles of Nebbiolo", "At Bin 2 I think I counted 4 bottles of Nebbiolo", "At Bin 2 I said we counted 4 bottles of Nebbiolo"])("never hides what else was said: %j", async (words) => {
    expect(await count(words, data())).toEqual([]);
  });
});
