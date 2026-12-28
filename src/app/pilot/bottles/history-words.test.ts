import { afterEach, describe, expect, it, vi } from "vitest";

import type { HistoryEntry } from "@/domains/pilot/bottles/port";

import { CELLAR, GIFT, HOME, RACK, TINTO, uuid } from "./bottles-test-helpers";
import { claimDateWords, earlierWords, entryWords, stateWords, vintageWords } from "./history-words";

const at = "2025-05-01T12:00:00.000000Z";
const row = { entryId: uuid(1), at };
const step = { ...row, version: 1 };
const drawn = { ...step, amountMl: 150, remainingMl: 600, operationKey: uuid(9), undone: false };
const open = { kind: "open", ...step } as const;
const left = (reason: Extract<HistoryEntry, { kind: "left" }>["reason"], ...words: string[]): [HistoryEntry, string, string[]] => [{ kind: "left", ...step, ...RACK, reason }, "Left Hall rack", ["Row 2, column 4.", ...words]];

afterEach(() => { vi.restoreAllMocks(); });

describe("the words of a history", () => {
  it.each<[HistoryEntry, string, string[]]>([
    [{ kind: "added", ...row, count: 6, place: CELLAR, note: " From the fair " }, "Added to your collection", ["6 bottles were added together.", "Kept in Home, Basement.", "Your note: From the fair"]],
    [{ kind: "added", ...row, count: 1, place: HOME, note: " " }, "Added to your collection", ["Kept in Home."]],
    [{ ...open, preservation: "none" }, "Opened", []], [{ ...open, preservation: "vacuum" }, "Opened", ["Kept with a vacuum stopper."]],
    [{ ...open, preservation: "argon" }, "Opened", ["Kept with argon."]], [{ ...open, preservation: "coravin" }, "Opened", ["Kept with Coravin."]],
    [{ kind: "pour", ...drawn }, "Poured 150 ml", ["600 ml were left."]], [{ kind: "pour", ...drawn, undone: true }, "Poured 150 ml", ["This was undone later."]],
    [{ kind: "pour", ...drawn, remainingMl: 1 }, "Poured 150 ml", ["1 ml was left."]], [{ kind: "undo", ...step, amountMl: 150, remainingMl: 1, undoes: uuid(2) }, "Put back 150 ml", ["An earlier line was undone. 1 ml was left."]],
    [{ kind: "waste", ...drawn, reason: "corked" }, "Threw away 150 ml", ["Reason: Corked", "600 ml were left."]],
    [{ kind: "waste", ...drawn, reason: "Broken cork" }, "Threw away 150 ml", ["Reason: Broken cork", "600 ml were left."]],
    [{ kind: "undo", ...step, amountMl: 150, remainingMl: 750, undoes: uuid(2) }, "Put back 150 ml", ["An earlier line was undone. 750 ml were left."]],
    [{ kind: "close", ...step }, "Finished", []], [{ kind: "count", ...step, remainingMl: 1 }, "Measured what was left", ["1 ml was left."]],
    [{ kind: "move", ...step, from: HOME, to: CELLAR }, "Moved to Home, Basement", ["Before: Home."]], [{ kind: "placed", ...step, ...RACK }, "Put in Hall rack", ["Row 2, column 4."]],
    [{ kind: "take_out", ...step, operationKey: uuid(9), undone: false, reason: "given_away", note: " To a cousin " }, "Taken out of your collection", ["Reason: Given away", "Your note: To a cousin"]],
    [{ kind: "take_out", ...step, operationKey: uuid(9), undone: true, reason: "A later reason", note: null }, "Taken out of your collection", ["Reason: A later reason", "This was undone later."]],
    [{ kind: "put_back", ...step, undoes: uuid(2) }, "Put back in your collection", ["An earlier line was undone."]],
    [{ kind: "year", ...row, before: { vintageKind: "unknown", vintageYear: null }, after: { vintageKind: "year", vintageYear: 2016 } }, "Vintage corrected: 2016", ["Before: not known. This goes for every bottle that you added as this wine."]],
    [{ kind: "year", ...row, before: { vintageKind: "year", vintageYear: 2016 }, after: { vintageKind: "non_vintage", vintageYear: null } }, "Vintage corrected: no vintage", ["Before: 2016. This goes for every bottle that you added as this wine."]],
    left("owner", "You moved it or took it out."), left("moved", "The bottle was moved."), left("opened", "The bottle was opened."), left("finished", "The bottle was finished."),
    left("retired", "The bottle left your collection."), left("unit_deleted", "That storage was removed from the map."), left("unit_changed", "The slots there were changed."),
  ])("says %j", (entry, title, details) => expect(entryWords(entry)).toEqual({ title, date: expect.stringMatching(/May 1(, 2025)?/), details }));

  it("dates what the owner said by their own date, and says when they wrote it and took it back", () => {
    const days = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString().replace("Z", "000Z");
    const day = (when: string) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(when));
    const [first, second] = [days(40), days(20)];
    const words = entryWords({ kind: "claim", ...row, at: second, said: GIFT, takenBackAt: days(0), earlier: [] });
    expect(words).toEqual({ title: "Received as a gift", date: "May 2019", details: [
      "From a cousin", "How you know: I was there. How sure you are: Sure.", expect.stringMatching(`^Written down ${day(second)}`), expect.stringMatching(/^You took this back today, /),
    ] });
    expect(earlierWords({ at: first, said: { ...GIFT, source: "seller" } })).toMatch(new RegExp(`^Received as a gift, May 2019\\. How you know: The seller said so\\. How sure you are: Sure\\. Written down ${day(first)}[^\\n]*\\.\\nFrom a cousin$`));
    expect(earlierWords({ at: first, said: { ...GIFT, when: null, words: null } })).toMatch(/^Received as a gift, date not known\. How[^\n]*\.$/);
  });

  // Two that end a time or a date with a full stop, and one that counts the years another way.
  it.each([
    ["es-MX", "1 may 2025, 12:00 p.m.", "mayo de 2019"], ["ru-RU", "1 мая 2025 г., 12:00", "май 2019 г"], ["th-TH", "1 พ.ค. 2025, 12:00", "พฤษภาคม 2019"],
  ])("writes a time and a date once and right on a device set to %s", (device, time, month) => {
    const Real = Intl.DateTimeFormat;
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locale, options) { return new Real(locale ?? device, { ...options, timeZone: options?.timeZone ?? "UTC" }); } as typeof Real);
    const words = entryWords({ kind: "claim", ...row, said: GIFT, takenBackAt: null, earlier: [] });
    expect(words.details.at(-1)).toBe(`Written down ${time.replace(/\.$/, "")}.`);
    expect(entryWords({ ...open, preservation: "none" }).date).toBe(time);
    expect(earlierWords({ at, said: GIFT })).toContain(`Received as a gift, ${month}. How you know`);
  });

  it("says how full a bottle is, and its vintage", () => {
    const state = (status: "sealed" | "open" | "closed", remainingMl: number, gone = false) => stateWords({ state: { status, remainingMl, version: 1 }, capacityMl: 750, gone });
    expect([state("sealed", 750), state("open", 600), state("closed", 0), state("sealed", 750, true)]).toEqual([
      "Sealed, 750 ml", "Open, 600 of 750 ml left", "Finished, 750 ml", "Sealed, 750 ml. No longer in your collection.",
    ]);
    expect((["non_vintage", "unknown"] as const).map((vintageKind) => vintageWords({ ...TINTO.wine, vintageKind, vintageYear: null }))).toEqual(["NV", "Vintage unknown"]);
    expect(vintageWords(TINTO.wine)).toBe("2016");
  });
});

describe("a date that the owner gave", () => {
  const zone = process.env.TZ;
  afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

  it.each(["America/Los_Angeles", "Pacific/Auckland"])("is the same day in %s", (name) => {
    process.env.TZ = name;
    expect([null, "2019", "2019-01", "2019-05-07"].map((when) => claimDateWords(when, "en-US"))).toEqual(["Date not known", "2019", "January 2019", "May 7, 2019"]);
  });

  it("stays in the calendar that the form asks for", () => expect(["2019", "2019-05"].map((when) => claimDateWords(when, "th-TH"))).toEqual(["2019", "พฤษภาคม 2019"]));
});
