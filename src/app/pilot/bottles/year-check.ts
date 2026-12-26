import { BOTTLES_REFUSALS, claimIsAhead, yearCommandSchema, type BottleVintage } from "@/domains/pilot/bottles/port";

import type { Checked } from "./command-form";

/** For when the page shows a newer vintage than the one that the person began with. */
export const NEWER = BOTTLES_REFUSALS.BOTTLES_CHANGED.message;
export const isSame = (one: BottleVintage, other: BottleVintage) => one.vintageKind === other.vintageKind && one.vintageYear === other.vintageYear;

/** `seen` is the vintage that the person began with, and `shown` the one that is on screen now. */
export function checkYear(form: FormData, bottleId: string, seen: BottleVintage, shown: BottleVintage, now = new Date()): Checked {
  const [vintageKind, typed] = ["vintageKind", "vintageYear"].map((name) => String(form.get(name) ?? "").trim());
  if (!vintageKind) return { problems: { vintageKind: "Choose one." } };
  const isYear = vintageKind === "year", vintageYear = isYear ? Number(typed) : null;
  const old = { problems: { vintageYear: "Use a year from 1800 on, like 2019." } };
  if (isYear && !/^\d{4}$/.test(typed)) return old;
  if (vintageKind === seen.vintageKind && vintageYear === seen.vintageYear) {
    return { problems: { [isYear ? "vintageYear" : "vintageKind"]: isSame(seen, shown) ? "This is what your collection says now. Change it, or cancel." : NEWER } };
  }
  if (isYear && claimIsAhead(typed, now)) return { problems: { vintageYear: "That year is still to come. Use one like 2019." } };
  const command = yearCommandSchema.safeParse({ kind: "correct_year", bottleId, vintageKind, vintageYear, seen: { vintageKind: seen.vintageKind, vintageYear: seen.vintageYear } });
  return command.success ? { command: command.data } : old;
}
