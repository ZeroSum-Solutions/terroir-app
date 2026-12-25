import { z } from "zod";
import { custodyId } from "@/domains/custody/contract";
import type { CountForm } from "@/domains/custody/count-form";
import type { RecoveryStorage } from "@/domains/custody/physical-recovery";
import type { CountGroupLine } from "./count-groups";
import { countReviewKey } from "./count-progress";

/**
 * How many bottles outside the count a line named when its number was typed or ticked, by saved line key. A person takes
 * that number off a whole-shelf count and the database sees only what moved after the count began, so a number built on an older one must be checked again.
 */
export type OutsideSeen = Readonly<Record<string, number>>;
const seenSchema = z.strictObject({ version: z.literal(1), sessionId: custodyId, packages: z.record(z.string(), z.number().int().nonnegative()) });

/** Beside the ticks, not in them: ticks saved by an earlier version keep their exact bytes. */
export function countOutsideKey(form: CountForm): string {
  return countReviewKey(form).replace("terroir:count-reviewed:", "terroir:count-outside:");
}
export function readOutsideSeen(storage: RecoveryStorage | null, form: CountForm): OutsideSeen {
  if (!storage) throw new Error("outside_storage_unavailable");
  const raw = storage.getItem(countOutsideKey(form));
  if (raw === null) return {};
  const saved = seenSchema.parse(JSON.parse(raw));
  if (saved.sessionId !== form.session.sessionId) throw new Error("outside_session_mismatch");
  return saved.packages;
}
/** Adds to what is saved, and reads it back before anything may rely on it. */
export function retainOutsideSeen(storage: RecoveryStorage | null, form: CountForm, seen: OutsideSeen): OutsideSeen {
  const packages = { ...readOutsideSeen(storage, form), ...seen }, key = countOutsideKey(form);
  const raw = JSON.stringify(seenSchema.parse({ version: 1, sessionId: form.session.sessionId, packages }));
  storage!.setItem(key, raw);
  if (storage!.getItem(key) !== raw) throw new Error("outside_not_retained");
  return packages;
}

/** What the given lines say now, for every sealed delivery behind them. */
export function outsideShown(lines: readonly CountGroupLine[]): OutsideSeen {
  return Object.fromEntries(lines.filter(line => line.kind === "lot").flatMap(line => line.members.map(member => [member.key, line.outside.packages])));
}
/** The lines whose bottles outside the count are no longer as many as shown. */
export function outsideMoved(shown: readonly CountGroupLine[], fresh: readonly CountGroupLine[]): CountGroupLine[] {
  const now = outsideShown(fresh);
  return shown.filter(line => line.kind === "lot" && line.members.some(member => now[member.key] !== line.outside.packages));
}
