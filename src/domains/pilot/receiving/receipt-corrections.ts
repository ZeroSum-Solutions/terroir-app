import { z } from "zod";
import { receivingId } from "./review-draft";

/**
 * Who corrected a receipt, when, why, and what became of a count of it. This
 * travels beside the receipt rows, like costs do: the rows, and the corrections
 * a device keeps, stay as they are.
 */
export const CORRECTOR_ROLES = ["owner", "manager", "receiver", "server", "custom"] as const;
const packages = z.number().int().min(0);

export const receiptCorrectionSchema = z.strictObject({
  receiptId: receivingId,
  correctedAt: z.string().datetime({ offset: true }),
  /** The note the person gave. Everyone who can see the receipt can read it. The ledger counts 1,000 characters, and one can be two units here. */
  reason: z.string().max(2000),
  /** The reader made this correction. */
  self: z.boolean(),
  /** The role they hold through the right they used. */
  role: z.enum(CORRECTOR_ROLES),
  /** Given to an owner only. */
  email: z.string().max(400).nullable(),
  /** Null when the delivery was only taken back. */
  replacedBy: receivingId.nullable(),
  /** What had been counted before the correction. Null when nobody had counted it. */
  countedPackages: packages.nullable(),
  /** The replacement is the same wine and size, so the count stands for it. */
  countKept: z.boolean(),
});
export type ReceiptCorrection = z.infer<typeof receiptCorrectionSchema>;

export const receiptCorrectionsSchema = z.strictObject({
  corrections: z.array(receiptCorrectionSchema),
  /** Replacement receipts that took over a count, with the number counted. */
  carried: z.array(z.strictObject({ receiptId: receivingId, countedPackages: packages })),
});
export type ReceiptCorrections = z.infer<typeof receiptCorrectionsSchema>;

type CorrectableRow = { receiptId: string; reversed: boolean; correctsReceiptId: string | null };
/** The receipts among these rows that a correction says something about, each once. */
export function receiptsWithCorrections(rows: readonly CorrectableRow[]): string[] {
  return [...new Set(rows.filter((row) => row.reversed || row.correctsReceiptId !== null).map((row) => row.receiptId))];
}

const ROLE_WORDS: Record<ReceiptCorrection["role"], string> = {
  owner: "an owner", manager: "a manager", receiver: "a receiver", server: "a server", custom: "a team member",
};
export const packageWords = (count: number) => `${count} ${count === 1 ? "package" : "packages"}`;
export function correctorWords({ self, role, email }: ReceiptCorrection): string {
  return self ? "you" : email ?? ROLE_WORDS[role];
}

/** What became of a count of the corrected delivery, or null when it had not been counted. */
export function countOutcomeWords({ countedPackages, countKept, replacedBy }: ReceiptCorrection): string | null {
  if (countedPackages === null) return null;
  const counted = `It had been counted at ${packageWords(countedPackages)}.`;
  if (countKept) return `${counted} That count was carried over to the receipt that replaced it.`;
  return `${counted} That count was set aside${replacedBy ? ", so the replacement needed its own count" : ""}.`;
}
export const carriedCountWords = (count: number) => `The earlier count of ${packageWords(count)} was carried over to this receipt.`;

/** Said before a correction is saved. The screen can't tell whether the delivery was counted, so it says "if". */
export function countNotice(change: "reverse" | "replace", sameWine: boolean | null): string {
  if (change === "reverse") return "If this delivery was counted, that count is set aside and none of it stays in stock.";
  if (sameWine === null) return "If this delivery was counted, the count stays when the right wine is the same wine and size. Otherwise count the right wine after you save.";
  return sameWine ? "If this delivery was counted, stock stays at the number that was counted, not the number you enter here."
    : "If this delivery was counted, that count is set aside. Count the right wine after you save.";
}
