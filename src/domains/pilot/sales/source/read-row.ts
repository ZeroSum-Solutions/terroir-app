import { MAX_LINE_ID, maxQuantity, type SalesLine, type SalesStatus, type SalesUnit } from "./contract";
import { sourceLineId } from "./ids";
import type { LocalTimeResult, VenueClock } from "./local-time";
import { tidyText, tidyWord, type SalesFileProfile } from "./profile";
import { readLocalTime, readOffsetTime, readPrice, readQuantity, splitDateAndTime } from "./values";

export type SalesFileField =
  | "check" | "line" | "revision" | "revisionSequence" | "itemKey" | "itemLabel" | "quantity" | "unit" | "status" | "occurredAt" | "unitPrice";
/** `field` is null when the row as a whole can't be read. `value` is only ever a value from a mapped column. */
export type RowIssue = { field: SalesFileField | null; message: string; value?: string };
/** One row, normalized, before it has an id. `null` means the file does not give it. */
export type SalesRowFacts = Omit<SalesLine, "sourceEventId" | "idOrigin" | "revisionSequence">
  & { check: string | null; line: string | null; revisionSequence: number | null };

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const TIME_PROBLEMS: Record<Exclude<LocalTimeResult["kind"], "exact">, string> = {
  invalid: "This is not a date and time that exists. Check the order of day and month.",
  missing: "This time did not exist at the venue: the clocks went forward over it. Check the time on the till.",
  ambiguous: "This time happened twice at the venue, because the clocks went back. Terroir can't tell which one it was.",
};

export function readSalesRow(cell: (column: string) => string, profile: SalesFileProfile, clock: VenueClock):
  { ok: true; facts: SalesRowFacts } | { ok: false; issues: RowIssue[] } {
  const issues: RowIssue[] = [];
  const problem = (field: SalesFileField, message: string, value?: string) => {
    issues.push({ field, message, ...(value ? { value: value.slice(0, 80) } : {}) });
    return null;
  };
  /** Null when the column is not mapped, or when the value is a problem already reported. */
  const read = (field: SalesFileField, column: string | null, name: string, max: number, required = true): string | null => {
    if (column === null) return null;
    const raw = cell(column).trim();
    if (CONTROL.test(raw)) return problem(field, `The ${name} has characters that can't be saved, such as a tab.`);
    // Two till ids can differ only in the spaces inside them, so those stay as they are.
    const value = field === "check" || field === "line" ? raw.normalize("NFC") : tidyText(raw);
    if (value === "") return required ? problem(field, `The ${name} is missing.`) : null;
    return value.length > max ? problem(field, `The ${name} is longer than ${max} characters.`) : value;
  };
  const meaning = <T extends string>(field: SalesFileField, column: string, name: string, words: { text: string; means: T }[]): T | null => {
    const raw = cell(column).trim();
    if (CONTROL.test(raw)) return read(field, column, name, 200) as null;
    const found = words.find((word) => tidyWord(word.text) === tidyWord(raw));
    if (found) return found.means;
    return tidyWord(raw) === "" ? problem(field, `The ${name} is missing.`)
      : problem(field, `The ${name} is a word that has no meaning set for it yet. Say what it means.`, tidyText(raw));
  };

  const { identity } = profile;
  const check = identity.kind === "line" ? null : read("check", identity.check, "check number", 90, identity.kind === "check_and_line");
  const line = identity.kind === "derived" ? null : read("line", identity.line, "line id", 90);
  // A derived id is a digest, so the length of its check number does not matter there.
  if (identity.kind !== "derived" && sourceLineId(...[check, line].filter((part) => part !== null)).length > MAX_LINE_ID) problem("line", "The check number and line id are too long together.");

  const sequenceText = read("revisionSequence", profile.revisionSequence, "revision order", 10);
  const revisionSequence = sequenceText === null ? null : Number(sequenceText);
  if (sequenceText !== null && (!/^\d+$/.test(sequenceText) || Number(sequenceText) > 2_147_483_647)) {
    problem("revisionSequence", "The revision order must be a whole number.", sequenceText);
  }
  // The number and not its text, so "1" and "01" are one revision.
  const revision = read("revision", profile.revision, "revision", 100) ?? (revisionSequence === null ? "1" : String(revisionSequence));

  const itemLabel = read("itemLabel", profile.itemLabel, "item name", 200);
  const itemKey = read("itemKey", profile.itemKey, "item code", 200);

  let status: SalesStatus | null = profile.status.kind === "fixed" ? profile.status.status
    : meaning("status", profile.status.column, "status", profile.status.words);
  const unit: SalesUnit | null = profile.unit.kind === "fixed" ? profile.unit.unit
    : meaning("unit", profile.unit.column, "unit", profile.unit.words);

  let quantity: number | null = null;
  const quantityText = read("quantity", profile.quantity, "quantity", 40);
  if (quantityText !== null) {
    const amount = readQuantity(quantityText, profile.decimalMark);
    if (!amount) problem("quantity", "The quantity must be a whole number.", quantityText);
    else if (amount.amount === 0) problem("quantity", "The quantity is zero.", quantityText);
    else if (unit && amount.amount > maxQuantity(unit)) problem("quantity", `The quantity is more than ${maxQuantity(unit).toLocaleString("en-US")}. Check it on the till.`, quantityText);
    else if (amount.negative && profile.negativeQuantity === "problem" && status !== "void" && status !== "refund") problem("quantity", "The quantity is below zero. Say whether that means a void or a refund.", quantityText);
    else {
      quantity = amount.amount;
      // A void or refund already says so in its own column; the minus adds nothing.
      if (amount.negative && profile.negativeQuantity !== "problem" && status === "sale") status = profile.negativeQuantity;
    }
  }

  let unitPrice: SalesLine["unitPrice"];
  if (profile.unitPrice) {
    const { column, currency } = profile.unitPrice;
    const priceText = read("unitPrice", column, "price", 40, false);
    if (priceText !== null) {
      const price = readPrice(priceText, profile.decimalMark, currency);
      if (!price) problem("unitPrice", `The price is not an amount in ${currency}, or it is too large.`, priceText);
      else if (price.negative && status === "sale") problem("unitPrice", "The price of a sale is below zero.", priceText);
      else unitPrice = { amountMinor: price.amountMinor, currency };
    }
  }

  const occurredAt = readWhen();
  function readWhen(): string | null {
    const when = profile.occurredAt;
    if (when.kind === "with_offset") {
      const value = read("occurredAt", when.column, "time", 60);
      return value === null ? null : readOffsetTime(value) ?? problem("occurredAt", "The time must be a full date and time with its offset, such as 2026-05-01T19:30:00Z.", value);
    }
    let parts: [string, string] | null;
    if (when.kind === "together") {
      const value = read("occurredAt", when.column, "date and time", 60);
      if (value === null) return null;
      parts = splitDateAndTime(value);
      if (!parts) return problem("occurredAt", "The date and time can't be read.", value);
    } else {
      const date = read("occurredAt", when.date, "date", 40);
      const time = read("occurredAt", when.time, "time", 40);
      if (date === null || time === null) return null;
      parts = [date, time];
    }
    const local = readLocalTime(...parts, when.order, when.clock);
    if (!local) {
      return problem("occurredAt", when.clock === "12h"
        ? "The date or time can't be read. This file should have times with AM or PM."
        : "The date or time can't be read. This file should have 24-hour times.", parts.join(" "));
    }
    const result = clock.toUtc(local);
    return result.kind === "exact" ? result.instant : problem("occurredAt", TIME_PROBLEMS[result.kind], parts.join(" "));
  }

  if (issues.length > 0 || itemLabel === null || quantity === null || unit === null || status === null || occurredAt === null) return { ok: false, issues };
  return {
    ok: true,
    facts: {
      check, line, revision, revisionSequence,
      itemKey: itemKey ?? itemLabel, itemKeyOrigin: itemKey === null ? "label" : "source", itemLabel,
      quantity, unit, status, occurredAt, ...(unitPrice ? { unitPrice } : {}),
    },
  };
}
