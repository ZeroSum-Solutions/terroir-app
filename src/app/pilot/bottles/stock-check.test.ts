import { describe, expect, it } from "vitest";

import { OUT_REASONS, type BottleVintage, type OwnBottle } from "@/domains/pilot/bottles/port";

import { TINTO, uuid } from "./bottles-test-helpers";
import { checkStock, stockActions, type StockAction } from "./stock-check";

const bottleId = uuid(1);
const is = (status: OwnBottle["state"]["status"], remainingMl: number) => ({ bottleId, state: { status, remainingMl, version: 4 }, gone: false, canService: true, wine: TINTO.wine });
function check(action: StockAction, bottle: ReturnType<typeof is>, values: Record<string, string>, now?: Date) {
  const form = new FormData();
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return checkStock(action, bottle, form, now);
}
const OPEN = is("open", 450);

describe("what can be recorded of a bottle", () => {
  it("fits its state, the likely thing first", () => {
    expect([is("sealed", 750), OPEN, is("open", 0), is("closed", 0)].map(stockActions)).toEqual([["open", "finish", "out", "year"], ["draw", "finish", "year"], ["finish", "year"], ["year"]]);
    expect([{ ...OPEN, gone: true }, { ...OPEN, canService: false }].map(stockActions)).toEqual([["year"], ["year"]]);
    // Taking a sealed bottle out doesn't need the right to open and pour.
    expect([{ ...is("sealed", 750), canService: false }, { ...is("sealed", 750), gone: true }].map(stockActions)).toEqual([["out", "year"], ["year"]]);
  });
});

describe("the commands of the form", () => {
  const seen = { bottleId, expectedVersion: 4 };
  it("opens a bottle with what keeps it fresh", () => {
    expect(check("open", is("sealed", 750), { preservation: "argon" })).toEqual({ commands: [{ kind: "open", ...seen, preservation: "argon" }] });
  });

  it("takes some out, as it was typed", () => {
    for (const amount of ["150", " 150 ml ", "150ML"]) expect(check("draw", OPEN, { fate: "pour", amount })).toEqual({ commands: [{ kind: "pour", ...seen, remainingMl: 450, amountMl: 150 }] });
    expect(check("draw", OPEN, { fate: "waste", reason: "corked", amount: "450" })).toEqual({ commands: [{ kind: "waste", reason: "corked", ...seen, remainingMl: 450, amountMl: 450 }] });
    // A reason that was chosen before it became a pour is not sent.
    expect(check("draw", OPEN, { fate: "pour", reason: "corked", amount: "1" })).toEqual({ commands: [{ kind: "pour", ...seen, remainingMl: 450, amountMl: 1 }] });
  });

  it("finishes a bottle in as many steps as it needs", () => {
    const kinds = (answer: ReturnType<typeof check>) => ("commands" in answer ? answer.commands.map((command) => [command.kind, "expectedVersion" in command && command.expectedVersion]) : answer);
    expect(kinds(check("finish", is("open", 0), {}))).toEqual([["close", 4]]);
    expect(kinds(check("finish", OPEN, { fate: "pour" }))).toEqual([["pour", 4], ["close", 5]]);
    expect(kinds(check("finish", is("sealed", 750), { fate: "waste", reason: "spoiled" }))).toEqual([["open", 4], ["waste", 5], ["close", 6]]);
    expect(check("finish", OPEN, { fate: "waste", reason: "spoiled" })).toMatchObject({ commands: [{ reason: "spoiled", amountMl: 450, remainingMl: 450 }, {}] });
  });

  it.each<[Record<string, string>, Record<string, string>]>([
    [{}, { fate: "Choose what happened to the wine.", amount: "Write how many millilitres, like 150." }],
    [{ fate: "waste", amount: "10" }, { reason: "Choose why." }], [{ fate: "waste", reason: "toString", amount: "10" }, { reason: "Choose why." }],
    ...["0", "-5", "1.5", "a lot", "1e2", ""].map((amount): [Record<string, string>, Record<string, string>] => [{ fate: "pour", amount }, { amount: "Write how many millilitres, like 150." }]),
    [{ fate: "pour", amount: "451" }, { amount: "Write at most 450 ml." }],
  ])("says what is wrong with %j", (values, problems) => expect(check("draw", OPEN, values)).toEqual({ problems }));

  it("asks nothing of the amount when all of it goes", () => {
    expect(check("finish", OPEN, {})).toEqual({ problems: { fate: "Choose what happened to the wine." } });
    expect(check("draw", is("open", 1), { fate: "pour", amount: "2" })).toEqual({ problems: { amount: "Write at most 1 ml." } });
  });

  it("takes a bottle out for every reason, with a note only if there is one", () => {
    const sends = (reason: string, note: string | null) => ({ commands: [{ kind: "take_out", ...seen, reason, note }] });
    for (const reason of Object.keys(OUT_REASONS)) expect(check("out", is("sealed", 750), { reason, note: " To a\tcousin\n" }), reason).toEqual(sends(reason, "To a cousin"));
    for (const note of ["", " \n", "\u0000"]) expect(check("out", is("sealed", 750), { reason: "sold", note })).toEqual(sends("sold", null));
    expect(check("out", is("sealed", 750), { reason: "lost", note: "a".repeat(500) })).toEqual(sends("lost", "a".repeat(500)));
    for (const reason of ["", "corked", "toString"]) expect(check("out", is("sealed", 750), { reason })).toEqual({ problems: { reason: "Choose why it leaves." } });
    expect(check("out", is("sealed", 750), { reason: "other", note: " " })).toEqual({ problems: { note: "Say why." } });
    expect(check("out", is("sealed", 750), { note: "a".repeat(501) })).toEqual({ problems: { reason: "Choose why it leaves.", note: "Use at most 500 characters." } });
  });

  const now = new Date("2025-06-01T12:00:00Z");
  /** The seen vintage is 2016 unless another one is given. */
  const year = (vintageKind: string, vintageYear?: string, { before, at = now }: { before?: BottleVintage; at?: Date } = {}) =>
    check("year", { ...OPEN, wine: { ...TINTO.wine, ...before } }, { vintageKind, ...(vintageYear === undefined ? {} : { vintageYear }) }, at);
  const corrects = (vintageKind: string, vintageYear: number | null, seen: object = { vintageKind: "year", vintageYear: 2016 }) => ({ commands: [{ kind: "correct_year", bottleId, vintageKind, vintageYear, seen }] });

  it("corrects the vintage to a year, to none, or to not known, with the one that the person saw", () => {
    expect([year("year", " 2015 "), year("year", "1800"), year("non_vintage"), year("unknown", "2015")]).toEqual([corrects("year", 2015), corrects("year", 1800), corrects("non_vintage", null), corrects("unknown", null)]);
    const before: BottleVintage = { vintageKind: "unknown", vintageYear: null };
    expect(year("year", "2016", { before })).toEqual(corrects("year", 2016, before));
    // It has begun somewhere, ten hours before it does in UTC.
    expect(year("year", "2026", { at: new Date("2025-12-31T14:00:00Z") })).toEqual(corrects("year", 2026));
  });

  it("says what is wrong with a vintage", () => {
    expect([year(""), year("toString")]).toEqual([{ problems: { vintageKind: "Choose one." } }, { problems: { vintageKind: "Choose one." } }]);
    for (const typed of ["", "19", "1799", "2e3", "02016", "20 16", "MMXVI", "-2015", "2015.0"]) expect(year("year", typed), typed).toEqual({ problems: { vintageYear: "Use a year from 1800 on, like 2019." } });
    for (const typed of ["2026", "9999"]) expect(year("year", typed), typed).toEqual({ problems: { vintageYear: "That year is still to come. Use one like 2019." } });
    const same = "This is what it was when you began. Change it, or cancel.";
    expect([year("year", "2016"), year("non_vintage", "", { before: { vintageKind: "non_vintage", vintageYear: null } })]).toEqual([{ problems: { vintageYear: same } }, { problems: { vintageKind: same } }]);
  });
});
