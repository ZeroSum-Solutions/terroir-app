import { expect, it } from "vitest";

import { OUT_REASONS, type OwnBottle } from "@/domains/pilot/bottles/port";

import { uuid } from "./bottles-test-helpers";
import { checkOut, whyItStays } from "./out-check";

const bottleId = uuid(7);
const is = (status: OwnBottle["state"]["status"], gone = false) => ({ bottleId, state: { status, remainingMl: status === "closed" ? 0 : 750, version: 3 }, gone });
function check(values: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return checkOut(form, is("sealed"));
}
const sends = (reason: string, note: string | null) => ({ command: { kind: "take_out", bottleId, expectedVersion: 3, reason, note } });

it("is for a sealed bottle that is still there", () => {
  const [opened, left] = ["It isn’t sealed any more. Only a sealed bottle can be taken out.", "It is no longer in your collection, so it can’t be taken out."];
  expect([is("sealed"), is("open"), is("closed"), is("sealed", true), is("closed", true)].map(whyItStays)).toEqual([null, opened, opened, left, left]);
});

it("takes every reason, and a note only if there is one", () => {
  for (const reason of Object.keys(OUT_REASONS)) expect(check({ reason, note: " To a\tcousin\n" }), reason).toEqual(sends(reason, "To a cousin"));
  for (const note of ["", " \n"]) expect(check({ reason: "sold", note })).toEqual(sends("sold", null));
  expect(check({ reason: "sold" })).toEqual(sends("sold", null));
  expect(check({ reason: "lost", note: "🍷".repeat(500) })).toEqual(sends("lost", "🍷".repeat(500)));
});

it("says what is wrong, in the order of the fields", () => {
  const reason = "Choose why it leaves.";
  for (const wrong of ["", "stolen", "toString"]) expect(check({ reason: wrong })).toEqual({ problems: { reason } });
  expect(check({ reason: "other", note: " " })).toEqual({ problems: { note: "Say why." } });
  const answer = check({ note: "🍷".repeat(501) });
  expect(answer).toEqual({ problems: { reason, note: "Use at most 500 characters." } });
  expect("problems" in answer && Object.keys(answer.problems)).toEqual(["reason", "note"]);
});
