import { z } from "zod";
import { SALES_STATUSES, SALES_UNITS } from "./contract";
import { isKnownCurrency } from "./values";

/** The same header or value however it was typed: composed accents, single spaces. */
export const tidyText = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();
/** The same till word in any letter case. */
export const tidyWord = (value: string) => tidyText(value).toLowerCase();

const column = z.string().max(200).transform(tidyText).refine((value) => value.length > 0, "Choose a column.");
const wordList = <T extends readonly [string, ...string[]]>(means: T) => z.array(z.strictObject({ text: z.string().max(200), means: z.enum(means) }))
  .min(1).max(100)
  .refine((words) => new Set(words.map((word) => tidyWord(word.text))).size === words.length, "Each word can mean only one thing.");
const dateOrder = z.enum(["ymd", "dmy", "mdy"]);
const clock = z.enum(["24h", "12h"]);

/**
 * How one venue's sales file is laid out: which column holds which fact, chosen by a person once and used again.
 * Plain data, so it can be stored or sent as JSON. Columns are named by their heading, never by position.
 * Anything the file leaves open (day or month first, decimal comma, what a minus means) is stated here, not guessed.
 */
export const salesFileProfileSchema = z.strictObject({
  version: z.literal(1),
  separator: z.enum([",", ";"]),
  decimalMark: z.enum([".", ","]),
  identity: z.discriminatedUnion("kind", [
    /** The line id is unique on its own, across checks and across files. */
    z.strictObject({ kind: z.literal("line"), line: column }),
    /** The line is only unique within its check, such as line 1, 2, 3. */
    z.strictObject({ kind: z.literal("check_and_line"), check: column, line: column }),
    /** The file has no line id. The check number, when there is one, still helps to tell lines apart. */
    z.strictObject({ kind: z.literal("derived"), check: column.nullable() }),
  ]),
  revision: column.nullable(),
  revisionSequence: column.nullable(),
  itemKey: column.nullable(),
  itemLabel: column,
  quantity: column,
  /** What a minus quantity means in this file. */
  negativeQuantity: z.enum(["problem", "void", "refund"]),
  unit: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("fixed"), unit: z.enum(SALES_UNITS) }),
    z.strictObject({ kind: z.literal("column"), column, words: wordList(SALES_UNITS) }),
  ]),
  status: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("fixed"), status: z.enum(SALES_STATUSES) }),
    z.strictObject({ kind: z.literal("column"), column, words: wordList(SALES_STATUSES) }),
  ]),
  occurredAt: z.discriminatedUnion("kind", [
    /** Calendar date and time in two columns. A trading date that stays the same after midnight does not fit here. */
    z.strictObject({ kind: z.literal("date_and_time"), date: column, time: column, order: dateOrder, clock }),
    z.strictObject({ kind: z.literal("together"), column, order: dateOrder, clock }),
    /** A full time with its own offset, such as 2026-05-01T19:30:00Z. */
    z.strictObject({ kind: z.literal("with_offset"), column }),
  ]),
  /** The price of one, not the total of the line. */
  unitPrice: z.strictObject({ column, currency: z.string().refine(isKnownCurrency, "Choose a currency.") }).nullable(),
}).superRefine((profile, context) => {
  if (profile.identity.kind === "derived" && (profile.revision || profile.revisionSequence)) {
    context.addIssue({ code: "custom", path: ["revision"], message: "A file without line ids can't say which line a revision replaces." });
  }
});
export type SalesFileProfile = z.infer<typeof salesFileProfileSchema>;

/** Every heading the profile reads. All other columns are dropped. */
export function profileColumns(profile: SalesFileProfile): string[] {
  const { identity, unit, status, occurredAt } = profile;
  const columns = [
    identity.kind === "line" ? null : identity.check,
    identity.kind === "derived" ? null : identity.line,
    profile.revision, profile.revisionSequence, profile.itemKey, profile.itemLabel, profile.quantity,
    unit.kind === "column" ? unit.column : null,
    status.kind === "column" ? status.column : null,
    ...(occurredAt.kind === "date_and_time" ? [occurredAt.date, occurredAt.time] : [occurredAt.column]),
    profile.unitPrice?.column ?? null,
  ];
  return [...new Set(columns.filter((name) => name !== null))];
}
