import { clearCountForm, countFormKey, readCountForm, readCountFormSnapshot, readCountRetiredSessions, readLegacyAmbiguousForm, retireCountSession, type CountForm } from "@/domains/custody/count-form";
import { completeCountPlanSession, completeSentCountSlice, restartCountPlanSession } from "@/domains/custody/count-plan-recovery";
import { storedKeys } from "@/domains/custody/count-plan-storage";
import type { CustodyScope } from "@/domains/custody/contract";
import { readPhysicalJournalSnapshot, type RecoveryStorage } from "@/domains/custody/physical-recovery";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { countOutsideKey } from "./count-outside";
import { countReviewKey } from "./count-progress";

const uuid = () => crypto.randomUUID();
const refusedKey = (user: string, scope: CustodyScope) => `${countFormKey(user, scope)}:refused`;

/** The numbers of the last count that was refused and then discarded, for reading only. Null when there are none to show. */
export function readRefusedCount(storage: RecoveryStorage | null, user: string, scope: CustodyScope): CountForm | null {
  try {
    const raw = storage?.getItem(refusedKey(user, scope)) ?? null;
    return raw === null ? null : readCountFormSnapshot({ getItem: () => raw, setItem: () => {}, removeItem: () => {} }, user, scope).form;
  } catch { return null; }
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
const AGAIN = "Press “Clear this closed count” to try again.";
/**
 * Closes the count on this device in steps that can each be repeated, so a failure half way, or a closed tab, is
 * finished by asking again: first it can never be recorded any more, then the plan moves on (recorded) or gets the same
 * part ready again (not recorded), and only then do the numbers go. `current` is asked before each step that another
 * tab could contradict by sending this very count.
 */
export function closeCount(storage: RecoveryStorage | null, form: CountForm, outcome: "recorded" | "discarded" | "refused", current: () => boolean): CloseResult {
  const user = form.actorUserId, scope = form.session.scope;
  const changed = (closed: boolean): CloseResult => ({ ok: false, closed, message: "This count was sent or changed in another tab, so nothing more was cleared. Reload the page to see what became of it." });
  if (!current()) return changed(false);
  if (outcome === "refused") {
    try {
      const raw = JSON.stringify(form), key = refusedKey(user, scope);
      storage!.setItem(key, raw); if (storage!.getItem(key) !== raw) throw new Error("not_retained");
    } catch { return { ok: false, closed: false, message: "This device couldn’t keep a copy of your numbers, so nothing was discarded." }; }
  }
  if (!retireCountSession(storage, user, scope, form.session.sessionId)) return { ok: false, closed: false, message: "The count couldn’t be closed. Your numbers are still saved." };
  if (!current()) return changed(true);
  try {
    if (outcome === "recorded") completeCountPlanSession(storage, user, scope, form.session);
    else restartCountPlanSession(storage, user, scope, form.session, uuid);
  } catch { return { ok: false, closed: true, message: `This count is closed and its numbers are kept for reading, but the count plan couldn’t be updated yet. ${AGAIN}` }; }
  if (!clearCountForm(storage, user, scope)) return { ok: false, closed: true, message: `This count is closed, but its numbers couldn’t be cleared from this device yet. ${AGAIN}` };
  try {
    storage!.removeItem(countReviewKey(form)); storage!.removeItem(countOutsideKey(form));
    if (outcome === "recorded") storage!.removeItem(refusedKey(user, scope));
  } catch { /* Only space is lost. */ }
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
  storage!.setItem(key, legacy.raw); if (storage!.getItem(key) !== legacy.raw) throw new Error("not_retained");
  if (!retireCountSession(storage, user, scope, legacy.session.sessionId)) throw new Error("not_retired");
  const recorded = journal?.request.action === "count" && journal.request.command.sessionId === legacy.session.sessionId;
  if (recorded) completeCountPlanSession(storage, user, scope, legacy.session); else restartCountPlanSession(storage, user, scope, legacy.session, uuid);
  if (!clearCountForm(storage, user, scope)) throw new Error("not_cleared");
}

/** A sent count that has no numbers left here was recorded after all: its part of the plan says so. */
export function settleSentCount(storage: RecoveryStorage | null, user: string, scope: CustodyScope, request: PhysicalRequest): void {
  if (request.action !== "count") return;
  try {
    if (storage?.getItem(countFormKey(user, scope)) === null) completeSentCountSlice(storage, user, scope, request.operationKey, request.command.sessionId);
  } catch { /* The count itself is recorded; the plan only keeps showing the part as set aside. */ }
}
