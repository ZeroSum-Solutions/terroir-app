import { expect, it } from "vitest";

import { BOTTLES_REFUSALS, type BottleVintage } from "@/domains/pilot/bottles/port";

import { uuid } from "./bottles-test-helpers";
import { checkYear } from "./year-check";

const now = new Date("2025-06-01T12:00:00Z");
const [bottleId, seen] = [uuid(7), { vintageKind: "year", vintageYear: 2016 } as BottleVintage];
function check(vintageKind: string, vintageYear: string | null, before = seen, time = now, shown = before) {
  const form = new FormData();
  form.set("vintageKind", vintageKind);
  if (vintageYear !== null) form.set("vintageYear", vintageYear);
  return checkYear(form, bottleId, before, shown, time);
}
const sends = (vintageKind: string, vintageYear: number | null, before = seen) => ({ command: { kind: "correct_year", bottleId, vintageKind, vintageYear, seen: before } });
const says = (name: string, words: string) => ({ problems: { [name]: words } });

it("takes a year, no year, or that nobody knows, with the vintage that was on screen", () => {
  expect(check("year", " 2015 ")).toEqual(sends("year", 2015));
  expect(check("year", "1800")).toEqual(sends("year", 1800));
  // The year field is gone for the other two, or left as it was.
  expect(check("non_vintage", null)).toEqual(sends("non_vintage", null));
  expect(check("unknown", "2015")).toEqual(sends("unknown", null));
  const none: BottleVintage = { vintageKind: "unknown", vintageYear: null };
  expect(check("year", "2016", none)).toEqual(sends("year", 2016, none));
  // Nothing but the vintage goes along.
  expect(check("year", "2016", { ...none, wineName: "Tinto" } as BottleVintage)).toEqual(sends("year", 2016, none));
});

it("says what is wrong", () => {
  expect(check("", null)).toEqual(says("vintageKind", "Choose one."));
  for (const typed of ["", "19", "1799", "2.5e3", "02016", "20 16", "MMXVI", "-2015", "2015.0"]) expect(check("year", typed), typed).toEqual(says("vintageYear", "Use a year from 1800 on, like 2019."));
  expect(check("year", "2026")).toEqual(says("vintageYear", "That year is still to come. Use one like 2019."));
  expect(check("year", "9999")).toEqual(says("vintageYear", "That year is still to come. Use one like 2019."));
  // It has begun somewhere, ten hours before it does in UTC.
  expect(check("year", "2026", seen, new Date("2025-12-31T14:00:00Z"))).toEqual(sends("year", 2026));
});

it("sends nothing when it is what the collection says", () => {
  const same = "This is what your collection says now. Change it, or cancel.";
  expect(check("year", "2016")).toEqual(says("vintageYear", same));
  expect(check("non_vintage", null, { vintageKind: "non_vintage", vintageYear: null })).toEqual(says("vintageKind", same));
  // The page shows another one by now, so it doesn't say that, and asks to look again.
  const newer: BottleVintage = { vintageKind: "year", vintageYear: 2014 };
  expect(check("year", "2016", seen, now, newer)).toEqual(says("vintageYear", BOTTLES_REFUSALS.BOTTLES_CHANGED.message));
  expect(check("year", "2014", seen, now, newer)).toEqual(sends("year", 2014));
});
