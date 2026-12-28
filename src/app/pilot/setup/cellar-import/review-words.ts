import { moneyWords } from "@/app/pilot/purchasing/purchasing-words";
import type { CellarPlan, NoteKind, PlanLine } from "@/domains/setup/cellar-import/plan";

const number = new Intl.NumberFormat("en");
export const counted = (count: number, noun: string) => `${number.format(count)} ${noun}${count === 1 ? "" : "s"}`;

/** "USD 1,234,567.89": the money words of the other pages, with the thousands apart because a whole cellar runs into millions. */
export function valueWords(minor: bigint, currency: string): string {
  return moneyWords(String(minor), currency).replace(/\d+(?=\.|$)/, (whole) => number.format(BigInt(whole)));
}

export type Totals = { wines: number; bottles: number; producers: number; value: bigint; uncosted: number };
export function totalsOf(lines: PlanLine[]): Totals {
  let bottles = 0, value = BigInt(0), uncosted = 0;
  const producers = new Set<string>();
  for (const line of lines) {
    bottles += line.bottles;
    producers.add(line.producer);
    if (line.costMinor !== null) value += BigInt(line.costMinor) * BigInt(line.bottles);
    else if (line.bottles > 0) uncosted += 1;
  }
  return { wines: lines.length, bottles, producers: producers.size, value, uncosted };
}

/** What a person should know of the whole file, said once and not on every line. */
export function fileNotes(plan: CellarPlan, lines: PlanLine[]): string[] {
  const assumed = lines.filter((line) => line.assumedSize).length;
  return [
    ...(plan.otherSheets.length > 0 ? [`Only the sheet ${plan.sheet} is read. Also in this file: ${plan.otherSheets.join(", ")}.`] : []),
    ...(plan.hasBottles ? [] : ["No column says how many bottles there are. The wines go on the list without stock."]),
    ...(plan.hasCost ? [] : ["No column gives a cost, so none is saved."]),
    ...(assumed > 0 ? [`${counted(assumed, "wine")} without a size ${assumed === 1 ? "is" : "are"} saved as 750 ml.`] : []),
    ...(plan.repeats > 0 ? [`${counted(plan.repeats, "row")} repeat${plan.repeats === 1 ? "s" : ""} a wine from an earlier row. Their bottles are added together.`] : []),
    ...(plan.unread.length > 0 ? [`Not brought in: ${plan.unread.join(", ")}.`] : []),
  ];
}

/** Rows whose note changes a number come first, then those with only something missing. */
const LIGHT: NoteKind[] = ["no_cost", "no_bottles", "cost_rounded"];
export function notedLines(lines: PlanLine[]): PlanLine[] {
  const noted = lines.filter((line) => line.notes.length > 0);
  const heavy = (line: PlanLine) => line.notes.some((note) => !LIGHT.includes(note.kind));
  return [...noted.filter(heavy), ...noted.filter((line) => !heavy(line))];
}
