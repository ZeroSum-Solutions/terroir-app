import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { countLotTargetKey, type CountForm } from "@/domains/custody/count-form";
import { savingRoom } from "@/domains/custody/count-storage-room";
import type { RecoveryStorage } from "@/domains/custody/physical-recovery";
import { loadStock } from "../service/physical-client-api";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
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
  savingRoom(storage!, form.actorUserId, form.session.scope, () => storage!.setItem(key, raw));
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
/** The same for a count that was sent. Null when a line has no saved amount, or stock no longer names its delivery, so nothing can be compared. */
export function outsideSinceSent(lines: readonly CountGroupLine[], { lots }: Pick<StockFacts, "lots">, seen: OutsideSeen): CountGroupLine[] | null {
  const sealed = lines.filter(line => line.kind === "lot").flatMap(line => line.members);
  return sealed.every(member => seen[member.key] !== undefined && lots.has(member.id)) ? outsideChangedSince(lines) : null;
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
/**
 * What current stock says about a sent count that has no answer yet. A version only goes up, and the database records a
 * count only while every version is the one the count expects. "moved": it can't be recorded any more, so sending it
 * finds out what became of it and changes nothing. "untouched": it isn't recorded, because recording it would have moved
 * a version. Anything else is "unknown". None of them is an answer: only a receipt or a refusal is.
 */
export function sentCountStanding({ command }: Extract<PhysicalRequest, { action: "count" }>, { versions }: StockFacts): "moved" | "untouched" | "unknown" {
  const rows = [...command.entries.map(entry => ({ now: versions.get(entry.bottleId), then: entry.expectedVersion, moves: true })),
    ...command.sealedEntries.map(entry => ({ now: versions.get(countLotTargetKey(entry)), then: entry.expectedPostingVersion, moves: entry.targetPackages !== entry.expectedPackages }))];
  if (rows.some(row => row.now !== undefined && row.now !== row.then)) return "moved";
  return rows.every(row => row.now !== undefined) && rows.some(row => row.moves) ? "untouched" : "unknown";
}
/**
 * What to say before the same sent count goes out again. Null when nothing stands in the way: asking is then safe, or
 * changes nothing. `fresh` is null when stock couldn't be read, `changed` when the sent numbers are no longer
 * the ones on this device, or nothing says what they were entered against.
 * With `about` null nothing is sent however often the person asks; otherwise the same `about` asked again sends it.
 */
export function resendWarning(request: Extract<PhysicalRequest, { action: "count" }>, fresh: StockFacts | null, changed: readonly CountGroupLine[] | null): { about: string | null; message: string } | null {
  if (!fresh) return { about: null, message: "Stock couldn’t be checked, so nothing was sent just now. This count stays saved, and it may already be recorded. Try again in a moment." };
  const standing = sentCountStanding(request, fresh);
  if (standing === "moved" || changed?.length === 0) return null;
  const known = standing === "untouched" ? "Nothing was sent just now, and stock shows this count hasn’t been recorded so far. Look at the shelf first: sending it now"
    : "Nothing was sent just now, and the count may already be recorded. If it isn’t, sending it now";
  const again = "and stock there can be wrong. Press “Check and send again” once more to send it anyway, then count there again.";
  if (!changed) return { about: standing, message: `Terroir can’t tell whether bottles outside this count changed since you entered these numbers. ${known} records them as they are, ${again}` };
  return { about: JSON.stringify([standing, outsideShown(changed)]), message: `Bottles outside this count changed for ${which(changed)} after you entered the number. ${known} records the number you entered before that change, ${again}` };
}
export function movedNotice(moved: readonly CountGroupLine[]): string {
  return `Nothing was recorded. Bottles outside this count changed for ${which(moved)}, so ${moved.length === 1 ? "its tick is" : "their ticks are"} cleared. Check the number and tick again before recording.`;
}
