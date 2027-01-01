import { describe, expect, it } from "vitest";

import { OUT_REASONS, type OwnBottle } from "@/domains/pilot/bottles/port";

import { uuid } from "./bottles-test-helpers";
import { checkStock, stockActions, type StockAction } from "./stock-check";

const bottleId = uuid(1);
const is = (status: OwnBottle["state"]["status"], remainingMl: number) => ({ bottleId, state: { status, remainingMl, version: 4 }, gone: false, canService: true });
function check(action: StockAction, bottle: ReturnType<typeof is>, values: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return checkStock(action, bottle, form);
}
const OPEN = is("open", 450);

describe("what can be recorded of a bottle", () => {
  it("fits its state, the likely thing first", () => {
    expect([is("sealed", 750), OPEN, is("open", 0), is("closed", 0)].map(stockActions)).toEqual([["open", "finish", "out"], ["draw", "finish"], ["finish"], []]);
    expect([{ ...OPEN, gone: true }, { ...OPEN, canService: false }].map(stockActions)).toEqual([[], []]);
    // Taking a sealed bottle out doesn't need the right to open and pour.
    expect([{ ...is("sealed", 750), canService: false }, { ...is("sealed", 750), gone: true }].map(stockActions)).toEqual([["out"], []]);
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
    const kinds = (answer: ReturnType<typeof check>) => ("commands" in answer ? answer.commands.map((command) => [command.kind, command.expectedVersion]) : answer);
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
});
