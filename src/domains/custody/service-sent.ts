import { z } from "zod";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import { serviceReceiptSchema } from "./physical-command";
import { readPhysicalJournalSnapshot, type PhysicalJournal } from "./physical-recovery";
import { canonicalPhysicalRequest, matchesPhysicalReceipt, physicalRequestSchema, type PhysicalRequest } from "./physical-request";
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
  const mark = journal.status === "confirmed" && journal.request.action === "comp" ? markRequest(record) : null;
  return mark && sameRequest(mark, journal.request) ? { ...record, outcome: "marked" } : record;
}
/** The records with the journal's answers applied, whether or not those have been written yet. */
export function withAnswers(records: SentRecord[], journal: PhysicalJournal | null): SentRecord[] {
  return records.flatMap(record => settled(record, journal) ?? []);
}
function write(storage: SentStorage, record: SentRecord): void {
  const key = keyOf(record.request), raw = JSON.stringify(recordSchema.parse(record));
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
    if (next === null) storage!.removeItem(keyOf(record.request)); else if (next !== record) write(storage!, next);
  }
  return { ...read, records: withAnswers(read.records, journal) };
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
/** `unsent`: the pour is recorded and its mark was never sent. `closed`: marked, left as an ordinary pour, or refused and cleared. */
export type MarkStage = "pour-unanswered" | "unsent" | "waiting" | "refused" | "closed";
export function markStage(record: SentRecord, journal: PhysicalJournal | null): MarkStage | null {
  if (!record.mark) return null;
  if (journal?.request.action === "comp" && journal.request.operationKey === record.mark.operationKey && journal.status !== "confirmed") {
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
/** Forgets an operation that never left. One the journal holds may have been sent, so it stays. */
export function takeBackSent(storage: SentStorage | null, request: PhysicalRequest): void {
  try {
    const journal = readJournal(storage, request.actorUserId, request.scope);
    if (journal && sameRequest(journal.request, request)) return;
    storage!.removeItem(keyOf(request));
  } catch { /* Kept: the screen offers to check it again. */ }
}
/** Forgets an operation the server refused, just before its refusal is cleared from the journal. */
export function dropRefusedSent(storage: SentStorage | null, request: PhysicalRequest): boolean {
  try {
    const journal = readJournal(storage, request.actorUserId, request.scope);
    if (!journal || !sameRequest(journal.request, request) || journal.status !== "stale" && journal.status !== "conflict") return false;
    storage!.removeItem(keyOf(request)); return true;
  } catch { return false; }
}
function find(storage: SentStorage | null, record: SentRecord): SentRecord | undefined {
  return readSent(storage, record.request.actorUserId, record.request.scope).records.find(item => sameRequest(item.request, record.request));
}
/** The record that this exact mark belongs to, if it may still be sent. Read again just before every send. */
export function mayMark(storage: SentStorage | null, request: PhysicalRequest): boolean {
  try {
    return readSent(storage, request.actorUserId, request.scope).records.some(record => {
      const mark = markOpen(record) ? markRequest(record) : null;
      return !!mark && sameRequest(mark, request);
    });
  } catch { return false; }
}
/**
 * Ends a mark without sending it. Sending writes the journal and then reads this record; this writes the record and
 * then reads the journal, so a tab that has started sending is always seen and wins.
 */
export function closeMark(storage: SentStorage | null, record: SentRecord, outcome: "left" | "refused"): "closed" | "sent" | "failed" {
  try {
    const inJournal = () => {
      const journal = readJournal(storage, record.request.actorUserId, record.request.scope);
      return journal?.request.action === "comp" && journal.request.operationKey === record.mark?.operationKey ? journal.status : null;
    };
    const refused = (status: ReturnType<typeof inJournal>) => status === "stale" || status === "conflict";
    const stored = find(storage, record);
    if (!stored || !markOpen(stored)) return stored?.outcome ? stored.outcome === "marked" ? "sent" : "closed" : "failed";
    const before = inJournal();
    if (before && !refused(before)) return "sent";
    write(storage!, { ...stored, outcome });
    const after = inJournal();
    if (after && !refused(after)) { write(storage!, stored); return "sent"; }
    return "closed";
  } catch { return "failed"; }
}
export function clearUnreadableSent(storage: SentStorage | null, user: string, scope: CustodyScope): boolean {
  try { for (const key of readSent(storage, user, scope).unreadable) storage!.removeItem(key); return true; } catch { return false; }
}
export const markFrom = (operationKey: string, reason: CompReason, note: string): SentMark => markSchema.parse({ operationKey, reason, note: note.trim() || null });
