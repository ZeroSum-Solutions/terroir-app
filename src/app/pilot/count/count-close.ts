import { clearCountForm, countFormKey, countLotTargetKey, readCountForm, readCountFormSnapshot, readCountRetiredSessions, readLegacyAmbiguousForm, retireCountSession, type CountForm } from "@/domains/custody/count-form";
import { completeCountPlanSession, completeSentCountSlice, restartCountPlanSession, restartSentCountSlice } from "@/domains/custody/count-plan-recovery";
import { isDeviceFull, savingRoom, storedKeys } from "@/domains/custody/count-storage-room";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import { readPhysicalJournalSnapshot, type RecoveryStorage } from "@/domains/custody/physical-recovery";
import { physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import { countOutsideKey } from "./count-outside";
import { countReviewKey } from "./count-progress";
import { isOlderCount } from "./count-request-guard";

type CountRequest = Extract<PhysicalRequest, { action: "count" }>;
const uuid = () => crypto.randomUUID();
const refusedKey = (user: string, scope: CustodyScope) => `${countFormKey(user, scope)}:refused`;

/** Bytes that were read already, as a storage to parse them from. */
const only = (raw: string): RecoveryStorage => ({ getItem: () => raw, setItem: () => {}, removeItem: () => {} });

/** The last count that was refused and then discarded: its numbers, or the request when only that was left on the device. */
export type RefusedCount = { sessionId: string } & ({ form: CountForm } | { sent: CountRequest });
/** For reading only. Null when there is none to show. */
export function readRefusedCount(storage: RecoveryStorage | null, user: string, scope: CustodyScope): RefusedCount | null {
  try {
    const raw = storage?.getItem(refusedKey(user, scope)) ?? null;
    if (raw === null) return null;
    const { sent } = JSON.parse(raw) as { sent?: unknown };
    if (sent === undefined) {
      const { form } = readCountFormSnapshot(only(raw), user, scope);
      return form && { sessionId: form.session.sessionId, form };
    }
    const request = physicalRequestSchema.parse(sent);
    return request.action === "count" && request.actorUserId === user && sameScope(request.scope, scope) ? { sessionId: request.command.sessionId, sent: request } : null;
  } catch { return null; }
}
/** Every line of the refused count was counted again by this one, so there is nothing left to look back at. */
function covers({ session }: CountForm, refused: RefusedCount): boolean {
  const mine = new Set([...session.bottles.map(row => row.bottleId), ...session.lots.map(countLotTargetKey)]);
  const theirs = "form" in refused ? [...refused.form.session.bottles.map(row => row.bottleId), ...refused.form.session.lots.map(countLotTargetKey)]
    : [...refused.sent.command.entries.map(row => row.bottleId), ...refused.sent.command.sealedEntries.map(countLotTargetKey)];
  return theirs.every(key => mine.has(key));
}
/**
 * Ticks and outside amounts of counts that are closed for good. Nothing reads them again, and left behind they slowly
 * fill what a browser gives a site. A closed count that is still on screen keeps its own.
 */
export function clearClosedCountRecords(storage: RecoveryStorage | null, user: string, scope: CustodyScope): void {
  try {
    const shown = readCountForm(storage, user, scope)?.session.sessionId;
    const closed = new Set(readCountRetiredSessions(storage, user, scope).filter(id => id !== shown));
    const owner = `${user}:${scope.actorId}:${scope.tenantId}:${scope.venueId}:`;
    for (const prefix of [`terroir:count-reviewed:v1:${owner}`, `terroir:count-outside:v1:${owner}`]) {
      for (const key of storedKeys(storage!, prefix)) if (closed.has(key.slice(prefix.length))) storage!.removeItem(key);
    }
  } catch { /* Only space is lost; the next closed count tries again. */ }
}

export type CloseResult = { ok: true } | { ok: false; closed: boolean; message: string };
const AGAIN = "Press “Clear this closed count” to try again.", AGAIN_REFUSED = "Press “Discard and reload stock” to try again.";
const CHANGED = "This count was sent or changed in another tab, so nothing more was cleared. Reload the page to see what became of it.";
const NOT_KEPT = "This device couldn’t keep a copy of your numbers, so nothing was discarded.";
const NO_ROOM = "This count is closed, but this device has no room to keep a copy of its numbers yet. What was sent is still saved. Reload the page, then press “Discard and reload stock”.";
const READ_AGAIN = "The numbers of this refused count can be read again, so nothing was discarded. Reload the page to see them, then press “Discard and reload stock”.";
const NOT_READ = "The numbers saved on this device couldn’t be read, so nothing was discarded. Reload the page and try again.";
const NOT_CLOSED = "The count couldn’t be closed. Your numbers are still saved.";

/** A save that closing a count needs. On a full device, and only then, what is left over from closed counts goes first, then finished plans. */
function closingRoom<T>(storage: RecoveryStorage | null, user: string, scope: CustodyScope, write: () => T): T {
  try { return write(); }
  catch (error) { if (!storage || !isDeviceFull(error)) throw error; clearClosedCountRecords(storage, user, scope); return savingRoom(storage, user, scope, write); }
}
/** Keeps the numbers of a refused count to look back at. "full" when only room is missing. */
function keepRefused(storage: RecoveryStorage, user: string, scope: CustodyScope, raw: string): boolean | "full" {
  const key = refusedKey(user, scope);
  try { closingRoom(storage, user, scope, () => storage.setItem(key, raw)); return storage.getItem(key) === raw; } catch (error) { return isDeviceFull(error) && "full"; }
}
function retire(storage: RecoveryStorage | null, user: string, scope: CustodyScope, sessionId: string): boolean {
  try { return closingRoom(storage, user, scope, () => retireCountSession(storage, user, scope, sessionId)); } catch { return false; }
}
/**
 * Closes the count on this device in steps that can each be repeated, so a failure half way, or a closed tab, is
 * finished by asking again: first it can never be recorded any more, then the plan moves on (recorded) or gets the same
 * part ready again (not recorded), and only then do the numbers go. `current` is asked before each step that another
 * tab could contradict by sending this very count. When there is no room for a second copy of refused numbers, they are
 * moved instead: until the copy is there, the refused request itself still holds what was sent.
 */
export function closeCount(storage: RecoveryStorage | null, form: CountForm, outcome: "recorded" | "discarded" | "refused", current: () => boolean): CloseResult {
  const user = form.actorUserId, scope = form.session.scope;
  const changed = (closed: boolean): CloseResult => ({ ok: false, closed, message: CHANGED });
  const again = outcome === "refused" ? AGAIN_REFUSED : AGAIN;
  if (!current()) return changed(false);
  const copy = JSON.stringify(form), kept = outcome !== "refused" || storage !== null && keepRefused(storage, user, scope, copy);
  if (!kept) return { ok: false, closed: false, message: NOT_KEPT };
  if (!retire(storage, user, scope, form.session.sessionId)) return { ok: false, closed: false, message: NOT_CLOSED };
  if (!current()) return changed(true);
  try {
    if (outcome === "recorded") completeCountPlanSession(storage, user, scope, form.session);
    else restartCountPlanSession(storage, user, scope, form.session, uuid);
  } catch { return { ok: false, closed: true, message: `This count is closed and its numbers are kept for reading, but the count plan couldn’t be updated yet. ${again}` }; }
  if (!clearCountForm(storage, user, scope)) return { ok: false, closed: true, message: `This count is closed, but its numbers couldn’t be cleared from this device yet. ${again}` };
  try {
    storage!.removeItem(countReviewKey(form)); storage!.removeItem(countOutsideKey(form));
  } catch { /* Only space is lost. */ }
  if (kept === "full" && keepRefused(storage!, user, scope, copy) !== true) return { ok: false, closed: true, message: NO_ROOM };
  try {
    const refused = outcome === "recorded" ? readRefusedCount(storage, user, scope) : null;
    if (refused && covers(form, refused)) storage!.removeItem(refusedKey(user, scope));
  } catch { /* Only space is lost. */ }
  clearClosedCountRecords(storage, user, scope);
  return { ok: true };
}

/** Whose numbers are saved here, from one read: a second read can fail where the first worked, and must not decide anything. */
function savedNumbers(storage: RecoveryStorage, user: string, scope: CustodyScope, sessionId: string): "none" | "this" | "other" | "unreadable" {
  try {
    const raw = storage.getItem(countFormKey(user, scope));
    return raw === null ? "none" : readCountForm(only(raw), user, scope)?.session.sessionId === sessionId ? "this" : "other";
  // An older count that is set aside with a button of its own, which waits for this refusal to go.
  } catch (error) { return isOlderCount(error) ? "other" : "unreadable"; }
}
/**
 * The same for a refused count whose numbers are gone from this device, for example because another tab closed it. What
 * was sent is kept to look back at, and its part of the plan starts again. Null when another count's numbers are saved here: they
 * are not this count's to close. When they are this count's after all, because the page couldn't read them before,
 * nothing is closed until they are on screen. Nor when nobody can tell whose they are.
 */
export function closeSentCount(storage: RecoveryStorage | null, request: CountRequest, current: () => boolean): CloseResult | null {
  const user = request.actorUserId, scope = request.scope, sessionId = request.command.sessionId;
  if (!storage) return { ok: false, closed: false, message: NOT_KEPT };
  const saved = savedNumbers(storage, user, scope, sessionId);
  if (saved === "other") return null;
  if (saved !== "none") return { ok: false, closed: false, message: saved === "this" ? READ_AGAIN : NOT_READ };
  if (!current()) return { ok: false, closed: false, message: CHANGED };
  // A close that stopped half way may have kept more than the request holds.
  if (readRefusedCount(storage, user, scope)?.sessionId !== sessionId && keepRefused(storage, user, scope, JSON.stringify({ sent: request })) !== true) return { ok: false, closed: false, message: NOT_KEPT };
  if (!retire(storage, user, scope, sessionId)) return { ok: false, closed: false, message: "The count couldn’t be closed. What was sent is still saved. " + AGAIN_REFUSED };
  try { restartSentCountSlice(storage, user, scope, request.operationKey, sessionId, uuid); }
  catch { return { ok: false, closed: true, message: `This count is closed and its numbers are kept for reading, but the count plan couldn’t be updated yet. ${AGAIN_REFUSED}` }; }
  clearClosedCountRecords(storage, user, scope);
  return { ok: true };
}

/**
 * An older count that can't be read without guessing is moved, unchanged, to a place of its own, so a new count can
 * start. Refused while anything sent from this device still waits for an answer.
 */
export function setAsideOlderCount(storage: RecoveryStorage | null, user: string, scope: CustodyScope): void {
  const legacy = readLegacyAmbiguousForm(storage, user, scope); if (!legacy) throw new Error("older_count_required");
  const journal = readPhysicalJournalSnapshot(storage, user, scope, "count").journal;
  if (journal && journal.status !== "confirmed") throw new Error("count_pending");
  const key = `${countFormKey(user, scope)}:set-aside:${legacy.session.sessionId}`;
  closingRoom(storage, user, scope, () => storage!.setItem(key, legacy.raw)); if (storage!.getItem(key) !== legacy.raw) throw new Error("not_retained");
  if (!retire(storage, user, scope, legacy.session.sessionId)) throw new Error("not_retired");
  const recorded = journal?.request.action === "count" && journal.request.command.sessionId === legacy.session.sessionId;
  if (recorded) completeCountPlanSession(storage, user, scope, legacy.session); else restartCountPlanSession(storage, user, scope, legacy.session, uuid);
  if (!clearCountForm(storage, user, scope)) throw new Error("not_cleared");
}

/**
 * A sent count that has no numbers left here was recorded after all: its part of the plan says so. False when that
 * couldn't be saved: the part then still shows as in progress, and nothing else on the page can move it on.
 */
export function settleSentCount(storage: RecoveryStorage | null, user: string, scope: CustodyScope, request: PhysicalRequest): boolean {
  if (request.action !== "count") return true;
  try {
    if (storage?.getItem(countFormKey(user, scope)) === null) completeSentCountSlice(storage, user, scope, request.operationKey, request.command.sessionId);
    return true;
  } catch { return false; }
}
