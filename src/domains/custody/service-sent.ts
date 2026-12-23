import { z } from "zod";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import { serviceReceiptSchema } from "./physical-command";
import { readPhysicalJournalSnapshot, type PhysicalJournal, type PhysicalSnapshot } from "./physical-recovery";
import { canonicalPhysicalRequest, matchesPhysicalReceipt, physicalRequestSchema, type PhysicalRequest } from "./physical-request";
import { applyAnswer, noteConfirmed, type AnswerEffect, type ServiceAnswer } from "./service-attempts";
import { compReasonSchema, createPourCompCommand, lossNoteSchema, type CompReason } from "./write-off";

/**
 * What was confirmed on this device, kept from before it is sent. Each operation has its own entry, so two tabs can't
 * overwrite each other's; the recovery journal has one place, which marking a pour takes over from the pour itself.
 * A pour given away is kept with its mark: both keys, the exact pour, and the confirmed reason and note. Editing or
 * removing a form never changes any of it. Only the pour's receipt and how the mark ended are added, once each.
 */
export interface SentStorage { readonly length: number; key(index: number): string | null; getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
const markSchema = z.strictObject({ operationKey: custodyId, reason: compReasonSchema, note: lossNoteSchema })
  .refine(mark => mark.reason !== "other" || mark.note !== null);
export type SentMark = z.infer<typeof markSchema>;
const recordSchema = z.strictObject({
  version: z.literal(1), savedAt: z.number().int().nonnegative(), request: physicalRequestSchema,
  mark: markSchema.optional(), receipt: z.unknown().optional(),
  /** The try that last left. Missing until the first one does. */
  attempt: z.number().int().min(1).optional(),
  /** `refused`: the server said no and the person cleared it. */
  outcome: z.enum(["marked", "left", "refused"]).optional(),
}).refine(({ request, mark, receipt, outcome }) => ["service", "write_off", "materialize"].includes(request.action)
  && (!mark || request.action === "service" && request.command.kind === "pour" && mark.operationKey !== request.operationKey)
  && (receipt === undefined || !!mark && matchesPhysicalReceipt(request, receipt))
  && (outcome === undefined || receipt !== undefined));
export type SentRecord = z.infer<typeof recordSchema>;
export type SentRead = { records: SentRecord[]; /** Storage keys of entries that can't be read. */ unreadable: string[] };

export function sentPrefix(user: string, scope: CustodyScope): string {
  const at = custodyScopeSchema.parse(scope);
  return `terroir:service-sent:v1:${custodyId.parse(user)}:${at.actorId}:${at.tenantId}:${at.venueId}:`;
}
const keyOf = (request: PhysicalRequest) => `${sentPrefix(request.actorUserId, request.scope)}${request.operationKey}`;
const sameRequest = (a: PhysicalRequest, b: PhysicalRequest) => canonicalPhysicalRequest(a) === canonicalPhysicalRequest(b);

function sentKeys(storage: SentStorage | null, user: string, scope: CustodyScope): string[] {
  if (!storage) throw new Error("sent_storage_unavailable");
  const prefix = sentPrefix(user, scope), keys: string[] = [];
  for (let index = 0; index < storage.length; index++) { const key = storage.key(index); if (key?.startsWith(prefix)) keys.push(key); }
  return keys.sort();
}
/** Everything kept, as stored. Equal text means nothing changed. */
export function sentRaw(storage: SentStorage | null, user: string, scope: CustodyScope): string {
  return JSON.stringify(sentKeys(storage, user, scope).map(key => [key, storage!.getItem(key)]));
}
export function parseSent(raw: string, user: string, scope: CustodyScope): SentRead {
  const read: SentRead = { records: [], unreadable: [] };
  for (const [key, value] of JSON.parse(raw) as [string, string | null][]) {
    if (value === null) continue;
    try {
      const record = recordSchema.parse(JSON.parse(value));
      if (record.request.actorUserId !== user || !sameScope(record.request.scope, scope) || keyOf(record.request) !== key) throw new Error("sent_context_mismatch");
      read.records.push(record);
    } catch { read.unreadable.push(key); }
  }
  read.records.sort((a, b) => a.savedAt - b.savedAt || (a.request.operationKey < b.request.operationKey ? -1 : 1));
  return read;
}
export function readSent(storage: SentStorage | null, user: string, scope: CustodyScope): SentRead {
  return parseSent(sentRaw(storage, user, scope), user, scope);
}

/** What the recovery journal adds to a record. Null once an operation without a mark is recorded. A refused one stays until it is discarded. */
function settled(record: SentRecord, journal: PhysicalJournal | null): SentRecord | null {
  if (!journal || record.outcome === "marked") return record;
  if (journal.request.operationKey === record.request.operationKey) {
    if (journal.status !== "confirmed" || !sameRequest(journal.request, record.request)) return record;
    return !record.mark ? null : record.receipt === undefined ? { ...record, receipt: journal.receipt } : record;
  }
  return journal.status === "confirmed" && holdsMark(record, journal) ? { ...record, outcome: "marked" } : record;
}
/** The records with the journal's answers applied, whether or not those have been written yet. */
export function withAnswers(records: SentRecord[], journal: PhysicalJournal | null): SentRecord[] {
  return records.flatMap(record => settled(record, journal) ?? []);
}
/** How a mark ended only moves forward: a choice stays, and only proof that the pour was marked replaces it. */
function further(stored: SentRecord, next: SentRecord): SentRecord {
  const outcome = next.outcome === "marked" || stored.outcome === undefined ? next.outcome : stored.outcome;
  const attempt = Math.max(stored.attempt ?? 0, next.attempt ?? 0);
  return { ...next, ...(next.receipt === undefined && stored.receipt !== undefined ? { receipt: stored.receipt } : {}), ...(outcome ? { outcome } : {}), ...(attempt ? { attempt } : {}) };
}
function write(storage: SentStorage, record: SentRecord): void {
  const stored = find(storage, record), key = keyOf(record.request), raw = JSON.stringify(recordSchema.parse(stored ? further(stored, record) : record));
  storage.setItem(key, raw);
  if (storage.getItem(key) !== raw) throw new Error("sent_storage_refused");
}
function readJournal(storage: SentStorage | null, user: string, scope: CustodyScope): PhysicalJournal | null {
  return readPhysicalJournalSnapshot(storage, user, scope, "service").journal;
}
/** Copies the stored journal's answers into the records, before anything else can take the journal's place. */
export function syncSent(storage: SentStorage | null, user: string, scope: CustodyScope): SentRead {
  const read = readSent(storage, user, scope), journal = readJournal(storage, user, scope);
  for (const record of read.records) {
    const next = settled(record, journal);
    if (next !== null && next !== record && !find(storage, record)) continue;
    if (next === null) storage!.removeItem(keyOf(record.request)); else if (next !== record) write(storage!, next);
  }
  return readSent(storage, user, scope);
}
/**
 * Settles an entry, in the caller's stock turn. Every receipt goes through here, from the server or found in the
 * history: the journal first, then its record, then the note other tabs hear. `note` is null unless it is recorded.
 */
export function settleAnswer(storage: SentStorage | null, stored: PhysicalSnapshot, sent: PhysicalSnapshot, answer: ServiceAnswer): { effect: AnswerEffect; snapshot: PhysicalSnapshot; note: string | null } {
  const result = applyAnswer(storage, stored, sent, answer);
  if (answer.kind !== "confirmed") return { ...result, note: null };
  const { request } = sent.journal!;
  try { syncSent(storage, request.actorUserId, request.scope); } catch { /* The journal has the answer; it is copied again before anything takes its place. */ }
  return { ...result, note: noteConfirmed(storage, request) };
}
/** Whether the journal holds an answer that hasn't been copied yet. */
export function syncNeeded(storage: SentStorage | null, user: string, scope: CustodyScope): boolean {
  const journal = readJournal(storage, user, scope);
  return readSent(storage, user, scope).records.some(record => settled(record, journal) !== record);
}

/** The mark this record allows, and only that one. Null until the receipt of its own pour is known. */
export function markRequest(record: SentRecord): PhysicalRequest | null {
  const { request, mark, receipt } = record;
  if (!mark || receipt === undefined || request.action !== "service") return null;
  const { command } = request, { eventId, postState } = serviceReceiptSchema.parse(receipt);
  const before = { ...postState, remainingMl: command.expectedRemainingMl, stateVersion: command.expectedVersion, status: command.expectedStatus };
  return { version: 1, actorUserId: request.actorUserId, scope: request.scope, operationKey: mark.operationKey, action: "comp",
    command: createPourCompCommand({ eventId, bottleId: command.bottleId, kind: command.kind, before, after: postState }, request.scope, mark) };
}
function holdsMark(record: SentRecord, journal: PhysicalJournal | null): boolean {
  const mark = journal?.request.action === "comp" ? markRequest(record) : null;
  return !!mark && sameRequest(mark, journal!.request);
}
/** What is kept for this request: the entry itself, or the pour it marks. */
export function recordFor(records: SentRecord[], request: PhysicalRequest): SentRecord | undefined {
  return records.find(record => { const own = request.action === "comp" ? markRequest(record) : record.request; return !!own && sameRequest(own, request); });
}
/** `unsent`: the pour is recorded and its mark was never sent. `closed`: marked, left as an ordinary pour, or refused and cleared. */
export type MarkStage = "pour-unanswered" | "unsent" | "waiting" | "refused" | "closed";
export function markStage(record: SentRecord, journal: PhysicalJournal | null): MarkStage | null {
  if (!record.mark) return null;
  if (journal && journal.status !== "confirmed" && holdsMark(record, journal)) {
    if (journal.clearing) return "closed";
    return journal.status === "stale" || journal.status === "conflict" ? "refused" : "waiting";
  }
  return record.outcome ? "closed" : record.receipt === undefined ? "pour-unanswered" : "unsent";
}
/** The pour is recorded and nothing says yet whether it is on the house. */
export const markOpen = (record: SentRecord) => !!record.mark && record.receipt !== undefined && !record.outcome;
/** Sent, or about to be, and not known to be recorded. */
export const unanswered = (record: SentRecord) => !record.outcome && (record.mark ? record.receipt === undefined : true);

export type KeepResult = "kept" | "again" | "other" | "unreadable" | "failed";
/**
 * Keeps an operation before it is sent. A new one is refused while another has no answer or an unfinished mark. It
 * looks again after saving: of two tabs saving at once, at least one sees the other and takes its own back, unsent.
 */
export function keepSent(storage: SentStorage | null, request: PhysicalRequest, mark?: SentMark): KeepResult {
  let mine = false;
  try {
    const other = () => {
      const read = syncSent(storage, request.actorUserId, request.scope), journal = readJournal(storage, request.actorUserId, request.scope);
      return read.unreadable.length ? "unreadable" as const
        : read.records.some(record => (unanswered(record) || markOpen(record)) && !sameRequest(record.request, request))
          || journal && journal.status !== "confirmed" && !sameRequest(journal.request, request) ? "other" as const : null;
    };
    const before = syncSent(storage, request.actorUserId, request.scope);
    if (before.records.some(record => sameRequest(record.request, request))) return "again";
    const refused = other();
    if (refused) return refused;
    // Finished ones were kept so the entries they belong to could be recognised. The next operation replaces those.
    for (const record of before.records) if (record.outcome) storage!.removeItem(keyOf(record.request));
    mine = true;
    write(storage!, { version: 1, savedAt: Date.now(), request, ...(mark ? { mark } : {}) });
    const after = other();
    if (after) { takeBackSent(storage, request); return after; }
    return "kept";
  } catch { if (mine) takeBackSent(storage, request); return "failed"; }
}
/** Forgets an operation that never left. One that has a try, an answer or the journal's place may have been sent, so it stays. */
export function takeBackSent(storage: SentStorage | null, request: PhysicalRequest): void {
  try {
    const journal = readJournal(storage, request.actorUserId, request.scope), record = findRequest(storage, request);
    if (!record || record.attempt || record.receipt !== undefined || record.outcome || journal && (sameRequest(journal.request, request) || holdsMark(record, journal))) return;
    storage!.removeItem(keyOf(request));
  } catch { /* Kept: the screen offers to check it again. */ }
}
/** Notes the try that is about to leave. `missing`: nothing is kept for it any more. */
export function noteAttempt(storage: SentStorage | null, request: PhysicalRequest, attempt: number): "noted" | "missing" | "failed" {
  try {
    const record = findRequest(storage, request);
    if (!record) return "missing";
    write(storage!, { ...record, attempt }); return "noted";
  } catch { return "failed"; }
}
/** Lets go of what is kept for a refused request, just before the journal clears it. A mark is closed; its pour stays. `false`: it is still kept. */
export function dropRefusedSent(storage: SentStorage | null, request: PhysicalRequest): boolean {
  try {
    if (request.action === "comp") { const record = recordFor(readSent(storage, request.actorUserId, request.scope).records, request); return !record || closeMark(storage, record, "refused") === "closed"; }
    const journal = readJournal(storage, request.actorUserId, request.scope);
    if (!journal || !sameRequest(journal.request, request) || !refusedBy(journal)) return false;
    storage!.removeItem(keyOf(request)); return storage!.getItem(keyOf(request)) === null;
  } catch { return false; }
}
/** Refused for good, or not taken by the server and looked up by a person before anything is cleared. */
const refusedBy = (journal: PhysicalJournal) => journal.status === "stale" || journal.status === "conflict" || journal.rejected === true;
function findRequest(storage: SentStorage | null, request: PhysicalRequest): SentRecord | undefined {
  return readSent(storage, request.actorUserId, request.scope).records.find(item => sameRequest(item.request, request));
}
const find = (storage: SentStorage | null, record: SentRecord) => findRequest(storage, record.request);
/**
 * Whether this exact mark may be sent for the first time. Read again just before it leaves. `closed`: it was already
 * marked, or refused and cleared. `failed`: the pour's receipt couldn't be saved with it, so nothing may take the journal's place.
 */
export function markState(storage: SentStorage | null, request: PhysicalRequest): "open" | "left" | "closed" | "failed" {
  try {
    const record = recordFor(syncSent(storage, request.actorUserId, request.scope).records, request);
    return !record ? "closed" : record.outcome === "left" ? "left" : record.outcome ? "closed" : "open";
  } catch { return "failed"; }
}
/**
 * Ends a mark without sending it, in the caller's stock turn. The journal is read again after writing. The choice is
 * never taken back: if the mark did leave, only its receipt replaces it.
 */
export function closeMark(storage: SentStorage | null, record: SentRecord, outcome: "left" | "refused"): "closed" | "sent" | "failed" {
  try {
    syncSent(storage, record.request.actorUserId, record.request.scope);
    const started = () => { const journal = readJournal(storage, record.request.actorUserId, record.request.scope); return !!journal && holdsMark(stored!, journal) && !(refusedBy(journal) && (outcome === "refused" || !journal.rejected)); };
    const stored = find(storage, record);
    if (!stored || !stored.mark || stored.receipt === undefined) return "failed";
    if (stored.outcome) return stored.outcome === "marked" ? "sent" : "closed";
    if (started()) return "sent";
    write(storage!, { ...stored, outcome });
    return started() ? "sent" : "closed";
  } catch { return "failed"; }
}
/** In the caller's stock turn. */
export function clearUnreadableSent(storage: SentStorage | null, user: string, scope: CustodyScope): boolean {
  try { for (const key of readSent(storage, user, scope).unreadable) storage!.removeItem(key); return true; } catch { return false; }
}
export const markFrom = (operationKey: string, reason: CompReason, note: string): SentMark => markSchema.parse({ operationKey, reason, note: note.trim() || null });
