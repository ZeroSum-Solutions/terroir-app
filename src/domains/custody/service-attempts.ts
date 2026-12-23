import type { CustodyScope } from "./contract";
import { assertPhysicalSnapshot, assertPhysicalSnapshotToken, physicalRecoveryKey, writePhysicalSnapshot, type PhysicalJournal, type PhysicalSnapshot, type RecoveryStorage } from "./physical-recovery";
import { canonicalPhysicalRequest, matchesPhysicalReceipt, type PhysicalRequest } from "./physical-request";

/**
 * Sending one service request, perhaps more than once and from more than one tab. Each try has a number, stored just
 * before it leaves. A refusal settles only the try it answers, and only while that is still the latest one. A valid
 * receipt says the request is recorded, whichever try it answers, so it always wins.
 */
const same = (journal: PhysicalJournal | null, request: PhysicalRequest) => journal?.canonicalRequest === canonicalPhysicalRequest(request);
/** May still be sent. One a person let go never is. */
export const unresolved = (journal: PhysicalJournal | null) => !journal?.clearing && (journal?.status === "prepared" || journal?.status === "uncertain");
/** Tries already begun. Entries saved before tries were numbered count as one once they were sent. */
export const attemptsOf = (journal: PhysicalJournal) => journal.attempt ?? (journal.status === "prepared" ? 0 : 1);

/** Stores the next try. The caller sends it, or takes it back with `undoAttempt`, before anything else can run. */
export function beginAttempt(storage: RecoveryStorage | null, expected: PhysicalSnapshot, request: PhysicalRequest, sentBefore = 0): PhysicalSnapshot {
  const current = expected.journal;
  if (expected.channel !== "service") throw new Error("service_request_required");
  if (current && !same(current, request) && current.status !== "confirmed") throw new Error("unresolved_operation");
  if (current && same(current, request) && !unresolved(current)) throw new Error("operation_settled");
  const begun = Math.max(sentBefore, current && same(current, request) ? attemptsOf(current) : 0);
  return writePhysicalSnapshot(storage, expected, { version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain", attempt: begun + 1 });
}
/** Nothing was sent: puts back exactly what was stored before this try. */
export function undoAttempt(storage: RecoveryStorage | null, begun: PhysicalSnapshot, before: PhysicalSnapshot): PhysicalSnapshot {
  assertPhysicalSnapshotToken(before); assertPhysicalSnapshot(storage, begun);
  if (before.key !== begun.key) throw new Error("context_mismatch");
  if (before.raw === null) storage!.removeItem(before.key); else storage!.setItem(before.key, before.raw);
  assertPhysicalSnapshot(storage, before);
  return before;
}

export type ServiceAnswer = { kind: "confirmed"; receipt: unknown } | { kind: "uncertain" | "stale" | "conflict" | "refused" };
/** `adopt`: what is stored now stands. `recorded-elsewhere`: recorded, but another request holds the journal. */
export type AnswerEffect = "confirmed" | "stale" | "conflict" | "rejected" | "adopt" | "recorded-elsewhere";
/** What an answer to `sent` does to the journal as stored now. `current`: the stored text is still that very try. */
export function answerEffect(stored: PhysicalJournal | null, sent: PhysicalJournal, current: boolean, kind: ServiceAnswer["kind"]): AnswerEffect {
  if (kind === "confirmed") {
    if (stored === null) return "confirmed";
    if (!same(stored, sent.request)) return "recorded-elsewhere";
    return stored.status === "confirmed" ? "adopt" : "confirmed";
  }
  if (!current || kind === "uncertain") return "adopt";
  // A refused request says nothing about the tries before it. Only the first try's refusal means it isn't recorded.
  return kind === "refused" ? attemptsOf(sent) > 1 ? "rejected" : "conflict" : kind;
}
export function applyAnswer(storage: RecoveryStorage | null, stored: PhysicalSnapshot, sent: PhysicalSnapshot, answer: ServiceAnswer): { effect: AnswerEffect; snapshot: PhysicalSnapshot } {
  assertPhysicalSnapshotToken(sent);
  const journal = sent.journal;
  if (!journal || sent.key !== stored.key) throw new Error("missing_operation");
  if (answer.kind === "confirmed" && !matchesPhysicalReceipt(journal.request, answer.receipt)) throw new Error("receipt_mismatch");
  const effect = answerEffect(stored.journal, journal, stored.raw === sent.raw, answer.kind);
  if (effect === "adopt" || effect === "recorded-elsewhere") return { effect, snapshot: stored };
  const { version, request, canonicalRequest, attempt } = journal, base = { version, request, canonicalRequest, ...(attempt ? { attempt } : {}) };
  return { effect, snapshot: writePhysicalSnapshot(storage, stored, effect === "rejected" ? { ...base, status: "uncertain", rejected: true }
    : { ...base, status: effect, ...(answer.kind === "confirmed" ? { receipt: answer.receipt } : {}) }) };
}
export type ClearReason = NonNullable<PhysicalJournal["clearing"]>;
/**
 * Letting an entry go takes several removals, so the decision is stored first. Whatever stops it halfway, the entry can
 * then only be finished clearing. `refused`: the server said no. `absent`, `recorded`: it won't check the entry, and a
 * person confirmed what the history says. Only exactly the entry they looked at.
 */
export function beginClearing(storage: RecoveryStorage | null, expected: PhysicalSnapshot, clearing: ClearReason): PhysicalSnapshot {
  if (!expected.journal) throw new Error("missing_operation");
  return writePhysicalSnapshot(storage, expected, { ...expected.journal, clearing });
}
/** The last step, once nothing else of the entry is kept. */
export function endClearing(storage: RecoveryStorage | null, expected: PhysicalSnapshot): PhysicalSnapshot {
  if (!expected.journal?.clearing) throw new Error("receipt_required");
  return writePhysicalSnapshot(storage, expected, null);
}

/**
 * The last operation known to be recorded from this device. The journal has one place, and the next request takes it
 * over, so a tab that was in the background could miss that anything was recorded. This survives that.
 */
const confirmedKey = (user: string, scope: CustodyScope) => physicalRecoveryKey(user, scope, "service").replace("terroir:physical:v1:service:", "terroir:service-confirmed:v1:");
export function isConfirmedKey(key: string | null, user: string, scope: CustodyScope) { return key === confirmedKey(user, scope); }
/** As stored: equal text means nothing new was recorded. */
export function readLastConfirmed(storage: RecoveryStorage | null, user: string, scope: CustodyScope): string | null {
  try { return storage?.getItem(confirmedKey(user, scope)) ?? null; } catch { return null; }
}
export function noteConfirmed(storage: RecoveryStorage | null, request: PhysicalRequest): void {
  try { storage?.setItem(confirmedKey(request.actorUserId, request.scope), JSON.stringify({ version: 1, operationKey: request.operationKey })); } catch { /* Only lists read earlier depend on it, and they can be loaded again. */ }
}
