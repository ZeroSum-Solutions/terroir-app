import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { CountForm } from "@/domains/custody/count-form";
import type { RecoveryStorage } from "@/domains/custody/physical-recovery";
import { loadStock } from "../service/physical-client-api";
import { stockFacts, type CountGroupLine, type StockFacts } from "./count-groups";
import { countReviewKey } from "./count-progress";

/**
 * How many bottles outside the count a line named when its number was typed or ticked, by saved line key. A person takes
 * that number off a whole-shelf count and the database can't check it, so a number built on an older one must be checked again.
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
/** The lines whose number was entered against another amount outside the count than stock has now. */
export function outsideChangedSince(lines: readonly CountGroupLine[]): CountGroupLine[] {
  return lines.filter(line => line.outsideWas !== null);
}
/** While a sent count waits for its answer, a line keeps its tick and still says that bottles outside the count changed. */
export function showOutsideChanges(lines: readonly CountGroupLine[], checked: readonly CountGroupLine[]): CountGroupLine[] {
  const was = new Map(checked.map(line => [line.key, line.outsideWas]));
  return lines.map(line => ({ ...line, outsideWas: was.get(line.key) ?? null }));
}
/** The lines whose bottles outside the count are no longer as many as shown. */
export function outsideMoved(shown: readonly CountGroupLine[], fresh: readonly CountGroupLine[]): CountGroupLine[] {
  const now = outsideShown(fresh);
  return shown.filter(line => line.kind === "lot" && line.members.some(member => now[member.key] !== line.outside.packages));
}
/** Stock as it is right now, or null when it can't be read for this same person and venue. */
export async function readStockNow(actorUserId: string, scope: CustodyScope): Promise<StockFacts | null> {
  const fresh = await loadStock({ businessId: scope.tenantId, venueId: scope.venueId });
  return fresh.kind === "loaded" && fresh.data.actorUserId === actorUserId && fresh.data.scope.actorId === scope.actorId ? stockFacts(fresh.data) : null;
}

const which = (moved: readonly CountGroupLine[]) => moved.length === 1 ? `${moved[0].wine} at ${moved[0].location}` : `${moved.length} lines`;
/** What to say before the same sent count goes out again. `null` for `changed` means stock couldn't be read. Null when nothing stands in the way. */
export function resendWarning(changed: readonly CountGroupLine[] | null): { about: string; message: string } | null {
  const once = "Nothing was sent just now, and the count may already be recorded.";
  if (changed === null) return { about: "unread", message: `Stock couldn’t be checked. ${once} Press “Check and send again” once more to send the same numbers without that check.` };
  if (!changed.length) return null;
  return { about: JSON.stringify(outsideShown(changed)), message: `Bottles outside this count changed for ${which(changed)} after you entered the number. ${once} If it isn’t, sending it now records the number you entered before that change, and stock there can be wrong. Press “Check and send again” once more to send it anyway, then count there again.` };
}
export function movedNotice(moved: readonly CountGroupLine[]): string {
  return `Nothing was recorded. Bottles outside this count changed for ${which(moved)}, so ${moved.length === 1 ? "its tick is" : "their ticks are"} cleared. Check the number and tick again before recording.`;
}
