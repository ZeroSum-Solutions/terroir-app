import { claimIsAhead, yearCommandSchema, type BottleVintage } from "@/domains/pilot/bottles/port";

import type { Checked } from "./command-form";

/** `seen` is the vintage that is on screen. */
export function checkYear(form: FormData, bottleId: string, seen: BottleVintage, now = new Date()): Checked {
  const [vintageKind, typed] = ["vintageKind", "vintageYear"].map((name) => String(form.get(name) ?? "").trim());
  if (!vintageKind) return { problems: { vintageKind: "Choose one." } };
  const isYear = vintageKind === "year", vintageYear = isYear ? Number(typed) : null;
  const old = { problems: { vintageYear: "Use a year from 1800 on, like 2019." } };
  if (isYear && !/^\d{4}$/.test(typed)) return old;
  if (vintageKind === seen.vintageKind && vintageYear === seen.vintageYear) return { problems: { [isYear ? "vintageYear" : "vintageKind"]: "This is what your collection says now. Change it, or cancel." } };
  if (isYear && claimIsAhead(typed, now)) return { problems: { vintageYear: "That year is still to come. Use one like 2019." } };
  const command = yearCommandSchema.safeParse({ kind: "correct_year", bottleId, vintageKind, vintageYear, seen: { vintageKind: seen.vintageKind, vintageYear: seen.vintageYear } });
  return command.success ? { command: command.data } : old;
}
