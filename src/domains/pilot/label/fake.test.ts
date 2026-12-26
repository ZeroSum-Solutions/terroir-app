import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MEDIA_MAX_BYTES } from "@/domains/pilot/media/port";
import { FIND_LIMIT, winesQuerySchema, WINES_VIEWS, type FoundWine } from "@/domains/pilot/wines/port";
import { createFakeLabel, INVENTED_LABELS, INVENTED_WINES, inventedReader, searchWines, type FakeAccount, type FakeLabelOptions } from "./fake";
import { labelFoundSchema, labelWordsSchema, LABEL_HOURLY_ALLOWANCE, LABEL_READER_SECONDS, type LabelMatch, type LabelPort, type LabelReading } from "./port";
import { keyOf } from "./rules";

const ANN = "a0000000-0000-0000-0000-000000000001";
const BEN = "a0000000-0000-0000-0000-000000000002";
const photo = Uint8Array.from([1, 2, 3]);
const says = (reading: unknown) => async () => reading as LabelReading;
const breaks = async () => { throw new Error("Domaine Fictif"); };

let ann: FakeAccount;
let clock: number;
/** The search answers what Wines' port allows, to a question that it allows. */
const searching = (wines?: readonly FoundWine[]): FakeLabelOptions["search"] => async (lookup) => {
  expect(winesQuerySchema.parse(lookup)).toEqual(lookup);
  return { ok: true, value: WINES_VIEWS.find.parse(searchWines(lookup, wines)) };
};
const make = (change: Partial<FakeLabelOptions> = {}) => createFakeLabel({
  accounts: [ann, { accountId: BEN }], reader: says({ state: "read", text: "Domaine Fictif\nLes Terrasses 2019" }),
  search: searching(), prepare: async (file) => ({ ok: true, value: Uint8Array.from(file) }), now: () => clock, ...change,
});
beforeEach(() => {
  ann = { accountId: ANN };
  clock = Date.UTC(2026, 11, 26, 10);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
/** Every answer has to be one that the port allows. */
async function read(port: LabelPort, file = photo, shown = ANN): Promise<string> {
  const answer = await port.read({ version: 1, accountId: shown }, file);
  return answer.ok ? labelWordsSchema.parse(answer.value).words : answer.refusal;
}
async function find(port: LabelPort, words: string): Promise<LabelMatch[]> {
  const answer = await port.find(words);
  if (!answer.ok) throw new Error(answer.refusal);
  return labelFoundSchema.parse(answer.value).matches;
}

describe("a photo", () => {
  it("gives the words of its label, in one line", async () => {
    expect(await read(make().as(ANN))).toBe("Domaine Fictif Les Terrasses 2019");
  });

  it("says so when there is no label to read, or more than one", async () => {
    for (const [reading, refusal] of [
      [{ state: "unreadable" }, "LABEL_UNREADABLE"], [{ state: "read", text: " — " }, "LABEL_UNREADABLE"],
      [{ state: "read", text: "" }, "LABEL_UNREADABLE"], [{ state: "several" }, "LABEL_SEVERAL"],
    ] as const) expect(await read(make({ reader: says(reading) }).as(ANN))).toBe(refusal);
  });

  it("says that the reader failed when it throws or answers something else", async () => {
    for (const reader of [breaks, says(null), says({ state: "read", text: null }), says({ state: "read", text: "Fictif", confidence: 1 }), says({ state: "unreadable", text: "Fictif" })]) {
      expect(await read(make({ reader }).as(ANN))).toBe("LABEL_READER_FAILED");
    }
  });

  it("waits no longer than it should for a reader, and tells it to stop", async () => {
    vi.useFakeTimers();
    for (const [patience, wait] of [[undefined, LABEL_READER_SECONDS * 1000], [5, 5]]) {
      let signal = AbortSignal.any([]);
      let answers = true;
      const reader = (_: Uint8Array, stop: AbortSignal) => {
        signal = stop;
        return answers ? says({ state: "unreadable" })() : new Promise<LabelReading>(() => undefined);
      };
      const port = make({ reader, patience }).as(ANN);
      expect(await read(port)).toBe("LABEL_UNREADABLE");
      expect([vi.getTimerCount(), signal.aborted]).toEqual([0, false]);
      answers = false;
      let answer = "";
      void read(port).then((given) => { answer = given; });
      await vi.advanceTimersByTimeAsync(wait! - 1);
      expect([answer, signal.aborted]).toEqual(["", false]);
      await vi.advanceTimersByTimeAsync(1);
      expect([answer, signal.aborted]).toEqual(["LABEL_READER_FAILED", true]);
    }
  });

  it("doesn't take what a reader answers only because it was stopped", async () => {
    const last = (_: Uint8Array, stop: AbortSignal) => new Promise<LabelReading>((resolve) => stop.addEventListener("abort", () => resolve({ state: "unreadable" })));
    expect(await read(make({ reader: last, patience: 1 }).as(ANN))).toBe("LABEL_READER_FAILED");
  });

  it("leaves nothing behind but who and when, and looking up words leaves nothing", async () => {
    const label = make();
    await read(label.as(ANN));
    await label.as(ANN).find("Fictif");
    expect(label.kept()).toEqual([{ accountId: ANN, at: clock }]);
  });

  it("puts nothing of a label in a log, also when the reader fails", async () => {
    const notes = (["error", "warn", "log", "info", "debug"] as const).map((kind) => vi.spyOn(console, kind).mockImplementation(() => undefined));
    for (const reader of [breaks, says({ state: "read", text: "Domaine Fictif" })]) await read(make({ reader }).as(ANN));
    expect(notes.flatMap((note) => note.mock.calls)).toEqual([]);
  });

  it("reaches the reader only after it was written again, and not at all when it can't be", async () => {
    const seen: number[][] = [];
    const reader = async (picture: Uint8Array): Promise<LabelReading> => {
      seen[seen.length] = [...picture];
      return { state: "unreadable" };
    };
    await read(make({ reader, prepare: async () => ({ ok: true, value: Uint8Array.from([9]) }) }).as(ANN));
    expect(await read(make({ reader, prepare: async () => ({ ok: false, refusal: "MEDIA_FILE_HEIC" }) }).as(ANN))).toBe("MEDIA_FILE_HEIC");
    expect(seen).toEqual([[9]]);
  });

  it("counts for the hour once it is past its size, whatever became of it", async () => {
    for (const change of [
      { prepare: async () => ({ ok: false, refusal: "MEDIA_BUSY" }) as const }, { reader: breaks }, { reader: says({ state: "several" }) },
    ]) {
      const label = make(change);
      await read(label.as(ANN));
      expect(label.kept()).toHaveLength(1);
    }
  });
});

describe("who gets a photo read", () => {
  it("is a signed-in person who may act, with the first reason why not", async () => {
    const label = make();
    expect(await read(label.as(null))).toBe("SETUP_AUTH_REQUIRED");
    expect(await read(label.as("a0000000-0000-0000-0000-000000000009"))).toBe("SETUP_AUTH_REQUIRED");
    Object.assign(ann, { turnedOff: true, joined: false, ageConfirmed: false, consented: false, suspended: true });
    for (const [change, refusal] of [
      [{ turnedOff: false }, "SETUP_ACTOR_DISABLED"], [{ joined: true }, "PEOPLE_NOT_JOINED"], [{ ageConfirmed: true }, "PEOPLE_AGE_NEEDED"],
      [{ consented: true }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: false }, "SAFETY_SUSPENDED"],
    ] as const) {
      expect(await read(label.as(ANN))).toBe(refusal);
      Object.assign(ann, change);
    }
    expect(label.kept()).toEqual([]);
    expect(await read(label.as(ANN))).toBe("Domaine Fictif Les Terrasses 2019");
  });

  it("is the person whose page it is, not whoever signed in on that device since", async () => {
    const label = make();
    expect(await read(label.as(BEN), photo, ANN)).toBe("ACCOUNT_CHANGED");
    expect(label.kept()).toEqual([]);
  });

  it("ends for the hour at the limit, for that person alone, and a refused try doesn't make it longer", async () => {
    const label = make({ reader: says({ state: "unreadable" }) });
    for (let n = 0; n < LABEL_HOURLY_ALLOWANCE.read_label; n += 1) expect(await read(label.as(ANN))).toBe("LABEL_UNREADABLE");
    clock += 3_600_000 - 1;
    expect(await read(label.as(ANN))).toBe("SAFETY_SLOW_DOWN");
    expect(label.kept()).toHaveLength(LABEL_HOURLY_ALLOWANCE.read_label);
    expect(await read(label.as(BEN), photo, BEN)).toBe("LABEL_UNREADABLE");
    clock += 1;
    expect(await read(label.as(ANN))).toBe("LABEL_UNREADABLE");
  });

  it("is asked in the port's order: signed in, a reader, the request, whose page, the size, and then the database", async () => {
    const off = make({ reader: null });
    const empty = new Uint8Array(0);
    ann.turnedOff = true;
    expect([off.as(ANN).photos, make().as(null).photos]).toEqual([false, true]);
    const broken = (label: typeof off, who: string | null) => label.as(who).read({ version: 1 } as never, empty);
    expect(await broken(off, null)).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
    expect(await broken(off, BEN)).toEqual({ ok: false, refusal: "LABEL_READER_OFF" });
    const label = make();
    expect(await broken(label, ANN)).toEqual({ ok: false, refusal: "LABEL_REQUEST_INVALID" });
    expect(await read(label.as(BEN), empty)).toBe("ACCOUNT_CHANGED");
    expect(await read(label.as(ANN), empty)).toBe("MEDIA_FILE_NOT_PHOTO");
    expect(await read(label.as(ANN), new Uint8Array(MEDIA_MAX_BYTES + 1))).toBe("MEDIA_FILE_TOO_LARGE");
    expect(await read(label.as(ANN), new Uint8Array(MEDIA_MAX_BYTES))).toBe("SETUP_ACTOR_DISABLED");
    expect(label.kept()).toEqual([]);
  });
});

describe("words", () => {
  it("find wines for a visitor too, and for somebody who may not act", async () => {
    Object.assign(ann, { joined: false, suspended: true });
    for (const who of [null, ANN]) expect(await find(make({ reader: null }).as(who), "Fictif Terrasses")).not.toEqual([]);
  });

  it("come back as they were asked, with the vintage beside the wine and the catalogs that were there", async () => {
    expect(await make().as(null).find(" Bodega  Ninguna Garnacha 2020 ")).toEqual({ ok: true, value: {
      words: "Bodega Ninguna Garnacha 2020", catalogs: ["lwin"], matches: [{ wine: { ...INVENTED_WINES[9], fit: "exact" }, confidence: "likely", vintage: 2020 }],
    } });
    // Nothing found is not the same as nothing to look in.
    expect(await make().as(null).find("Kellerei Nirgends")).toEqual({ ok: true, value: { words: "Kellerei Nirgends", matches: [], catalogs: ["lwin"] } });
    expect(await make({ search: searching([]) }).as(null).find("Fictif")).toEqual({ ok: true, value: { words: "Fictif", matches: [], catalogs: [] } });
  });

  it("find the wine that fits, also among more than one answer holds, in pages as in catalogs", async () => {
    for (const n of [0, 9]) {
      const like = (id: number, producer: string, name: string) => ({
        ...INVENTED_WINES[n], ...(n === 0 ? { wineId: `7e000000-0000-0000-0000-000000000${100 + id}` } : { entry: { catalog: "lwin", entryId: String(id) } }), producer, name,
      }) as FoundWine;
      const among = async (words: string, others: (id: number) => FoundWine, right: FoundWine) =>
        (await find(make({ search: searching([...Array.from({ length: FIND_LIMIT + 5 }, (_, id) => others(id + 10)), right]) }).as(null), words))[0];
      // Twenty wines of others that half fit.
      const grand = like(1, "Château Nulpart", "Grand Vin");
      expect(await among("Château Nulpart Grand Vin 2015", (id) => like(id, `Château Autre ${id}`, "Grand Vin"), grand)).toMatchObject({ wine: { ...grand, fit: "exact" }, confidence: "likely", vintage: 2015 });
      const kabinett = like(1, "Weingut Beispiel", "Riesling Kabinett");
      expect(await among("Weingut Beispiel Riesling Kabinett feinherb", (id) => like(id, `Weingut Nirgends${id}`, "Riesling Kabinett"), kabinett))
        .toMatchObject({ wine: { ...kabinett, fit: "part" }, confidence: "possible" });
      // The plain wine of an estate, whose longer names all hold the same words.
      const plain = like(1, "Weingut Beispiel", "Riesling");
      expect(await among("Weingut Beispiel Riesling 2021", (id) => like(id, "Weingut Beispiel", `Riesling Steillage ${id}`), plain)).toMatchObject({ wine: { ...plain, fit: "exact" }, confidence: "likely" });
      // One that is called like the region that all of them come from.
      const region = { region: "Côtes du Lac" };
      const village = { ...like(1, "Domaine Fictif", "Côtes du Lac"), ...region };
      expect(await among("Domaine Fictif Côtes du Lac 2019", (id) => ({ ...like(id, "Domaine Fictif", `Parcelle ${id}`), ...region }), village)).toMatchObject({ wine: { ...village, fit: "exact" }, confidence: "likely" });
      // A wine that is called like a year, beside others of its estate.
      const year = like(1, "Bodega Ninguna", "1842");
      expect(await among("Bodega Ninguna 1842", (id) => like(id, "Bodega Ninguna", `Tinto${id}`), year)).toMatchObject({ wine: { ...year, fit: "exact" }, confidence: "likely", vintage: null });
    }
  });

  it("are refused when there are none, and a refusal of Wines is passed on", async () => {
    expect(await make().as(null).find(" ")).toEqual({ ok: false, refusal: "LABEL_REQUEST_INVALID" });
    const refused = { ok: false, refusal: "PEOPLE_AGE_NEEDED" } as const;
    for (const from of ["page", "catalog"]) {
      expect(await make({ search: async (lookup) => (lookup.from === from ? refused : searching()(lookup)) }).as(ANN).find("Fictif")).toEqual(refused);
    }
  });

  it("give a copy, so nobody can change a wine through it", async () => {
    const wines = searchWines({ view: "find", text: "Fictif" });
    const answer = await make({ search: async () => ({ ok: true, value: wines }) }).as(null).find("Fictif");
    if (!answer.ok) throw new Error(answer.refusal);
    answer.value.matches[0].wine.name = "Changed";
    expect(wines.wines.map(({ name }) => name)).not.toContain("Changed");
  });
});

it("throws a fault that is not a refusal", async () => {
  await expect(make({ search: breaks }).as(null).find("Fictif")).rejects.toThrow("Domaine Fictif");
  await expect(read(make({ prepare: breaks }).as(ANN))).rejects.toThrow("Domaine Fictif");
});

describe("the invented wines and labels", () => {
  /**
   * How many labels lead to their wine. It counts what the lookup makes of a reader's words, not how well any reader reads:
   * the words are invented too. `wrong`: another wine than the one in the photo was called likely.
   */
  it("reach their wine as often as this says, and never call another wine likely", async () => {
    const counts = { first: 0, listed: 0, missed: 0, notHere: 0, unread: 0, wrong: 0 };
    for (const { reading, wine } of INVENTED_LABELS) {
      const words = await read(make({ reader: says(reading) }).as(ANN));
      if (words.startsWith("LABEL_")) {
        counts.unread += 1;
        continue;
      }
      const matches = await find(make().as(ANN), words);
      const place = wine ? matches.findIndex((match) => keyOf(match.wine) === keyOf(wine)) : -1;
      counts[!wine ? "notHere" : place === 0 ? "first" : place > 0 ? "listed" : "missed"] += 1;
      if (matches.some((match, index) => match.confidence === "likely" && index !== place)) counts.wrong += 1;
    }
    expect(counts).toEqual({ first: 8, listed: 2, missed: 1, notHere: 2, unread: 2, wrong: 0 });
  });

  it("are found as Wines would: all words, all but a letter, or at least half", () => {
    const fits = (text: string, from?: "page" | "catalog") => searchWines({ view: "find", text, from }).wines.map((wine) => [wine.name, wine.fit]);
    expect(fits("Bodega Ninguna Garnacha")).toEqual([["Garnacha", "exact"]]);
    expect(fits("Garnacia Ninguna")).toEqual([["Garnacha", "close"]]);
    expect(fits("Garnacha Nirgends")).toEqual([["Garnacha", "part"]]);
    expect(fits("Garnacha Nirgends Riesling")).toEqual([]);
    expect(fits("Garnacha", "page")).toEqual([]);
    // A letter that is missing from a word of five, but not from a shorter one, and a number in it is no letter.
    expect(fits("Nulpart Baon")).toEqual([["Grand Vin", "close"], ["Grand Vin", "part"]]);
    const green = { ...INVENTED_WINES[0], name: "Vert" };
    expect(["Fictif Vert", "Fictif Verd", "Fictif Ver"].map((text) => searchWines({ view: "find", text }, [green]).wines[0].fit)).toEqual(["exact", "part", "part"]);
    expect(fits("Nulpart Bar0n")[0]).toEqual(["Grand Vin", "part"]);
    // A word that is typed twice counts twice.
    expect([fits("Garnacha Nirgends Nirgends"), fits("Garnacha Garnacha Nirgends Nirgends")]).toEqual([[], [["Garnacha", "part"]]]);
    // The region and the country count too.
    expect(fits("Baron Grand Vin Bordeaux", "page")[0]).toEqual(["Grand Vin", "exact"]);
    expect(fits("Garnacha Spain")).toEqual([["Garnacha", "exact"]]);
  });

  it("are listed as Wines would: pages first, then by fit, by how many words are there and by the fewest that nobody typed, twenty at a time", () => {
    const [first] = INVENTED_WINES;
    const listed = (text: string, ...wines: FoundWine[]) => searchWines({ view: "find", text }, wines).wines.map((wine) => [wine.from, wine.name, wine.fit]);
    const called = (name: string, more: Partial<FoundWine> = {}) => ({ ...first, name, ...more } as FoundWine);
    expect(searchWines({ view: "find", text: "Bodega Fictif" }).wines.map(({ from }) => from)).toEqual(["page", "page", "catalog", "catalog"]);
    expect(listed("Domaine Fictif Terrasses", { ...INVENTED_WINES[8], fit: null } as FoundWine, called("Terrases"), called("Les Terrasses du Lac Vert")))
      .toEqual([["page", "Les Terrasses du Lac Vert", "exact"], ["page", "Terrases", "close"], ["catalog", "Les Terrasses", "exact"]]);
    expect(listed("Domaine Fictif Rouge Vieux", called("Blanc"), called("Rouge Grand Lac"))).toEqual([["page", "Rouge Grand Lac", "part"], ["page", "Blanc", "part"]]);
    expect(listed("Fictif", called("Lac Lac Lac"), called("Grand Lac"))).toEqual([["page", "Grand Lac", "exact"], ["page", "Lac Lac Lac", "exact"]]);
    // A wine that is called like its region, beside one that only comes from there.
    expect(listed("Domaine Fictif Côtes du Lac", called("Rouge", { region: "Côtes du Lac" }), called("Côtes du Lac"))).toEqual([["page", "Côtes du Lac", "exact"], ["page", "Rouge", "exact"]]);
    const many = (count: number) => searchWines({ view: "find", text: "Fictif" }, Array.from({ length: count }, (_, n) => called(`Parcelle ${n}`)));
    expect([many(FIND_LIMIT), many(FIND_LIMIT + 1)].map(({ wines, next }) => [wines.length, next !== null])).toEqual([[FIND_LIMIT, false], [FIND_LIMIT, true]]);
  });

  it("come from the size of the photo, so the same photo gives the same label", async () => {
    for (const [index, { reading }] of INVENTED_LABELS.entries()) {
      expect(await inventedReader(new Uint8Array(index + INVENTED_LABELS.length), AbortSignal.any([]))).toEqual(reading);
    }
  });
});
