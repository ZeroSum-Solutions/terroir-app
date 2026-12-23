import type { ServiceCommand } from "@/domains/custody/physical-command";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { formContradiction, type BottleForm } from "@/domains/custody/service-form";
import { markStage, type MarkStage, type SentRecord } from "@/domains/custody/service-sent";
import type { DisposalCommand } from "@/domains/custody/write-off";

/** A command that changes one bottle: an ordinary service entry, a write-off, a whole-bottle sale or an undo. */
export type BottleCommand = ServiceCommand | DisposalCommand;
const commandOf = (request: PhysicalRequest | undefined): BottleCommand | null => request?.action === "service" || request?.action === "write_off" ? request.command : null;
export function bottleCommand(journal: PhysicalJournal | null): BottleCommand | null { return commandOf(journal?.request); }

/** The command says exactly what this entry says. An entry edited after it was sent is a different one. */
export function entryMatchesCommand(draft: BottleForm, command: BottleCommand | null): boolean {
  if (!command || command.bottleId !== draft.bottle.bottleId || command.expectedVersion !== draft.bottle.stateVersion || command.kind !== draft.action || formContradiction(draft)) return false;
  if (command.kind === "open") return command.preservationMethod === draft.preservationMethod;
  if (command.kind === "pour") return command.amountMl === Number(draft.amount);
  if (command.kind === "waste") return command.amountMl === Number(draft.amount) && command.reason === draft.reason.trim();
  if (command.kind === "write_off") return command.reason === draft.writeOffReason && (command.note ?? "") === draft.reason.trim();
  return true;
}

/** What this device knows was sent: the last request, and every operation kept with it. `records` carry the journal's answers. */
export type Sent = { journal: PhysicalJournal | null; records: SentRecord[] };
/** This entry is what was sent, with the same mark or with none. An ordinary pour never matches one given away. */
export function entryIsRecord(entry: BottleForm, { request, mark }: SentRecord): boolean {
  return entryMatchesCommand(entry, commandOf(request)) && (entry.comp ? !!mark && mark.reason === entry.comp.reason && (mark.note ?? "") === entry.comp.note.trim() : !mark);
}
const recordOf = (entry: BottleForm, { records }: Sent) => records.find(record => entryIsRecord(entry, record));
function inJournal(entry: BottleForm, { journal, records }: Sent): boolean {
  return !entry.comp && entryMatchesCommand(entry, bottleCommand(journal)) && !records.some(({ request, mark }) => mark && request.operationKey === journal?.request.operationKey);
}
/** The answers on this device prove this entry is in the database. For a pour given away, that says nothing yet about its mark. */
export function entryRecorded(entry: BottleForm, sent: Sent): boolean {
  return recordOf(entry, sent)?.receipt !== undefined || sent.journal?.status === "confirmed" && inJournal(entry, sent);
}
/** Sent, with no answer. It may be recorded, so nothing may call it unsent. One the server refused is known not to be. */
export function entryAwaiting(entry: BottleForm, sent: Sent): boolean {
  const record = recordOf(entry, sent), status = sent.journal?.status;
  if (record && record.request.operationKey === sent.journal?.request.operationKey && (status === "stale" || status === "conflict")) return false;
  return record ? record.receipt === undefined : (sent.journal?.status === "prepared" || sent.journal?.status === "uncertain") && inJournal(entry, sent);
}
export function entryMarkStage(entry: BottleForm, sent: Sent): MarkStage | null {
  const record = entry.comp && recordOf(entry, sent);
  return record ? markStage(record, sent.journal) : null;
}
export const entryMarked = (entry: BottleForm, sent: Sent) => !!entry.comp && recordOf(entry, sent)?.outcome === "marked";

/** Everything a person must choose first is there, and it says one thing. The database checks again. */
export function entryComplete(entry: BottleForm | undefined): boolean {
  if (entry && formContradiction(entry)) return false;
  if (entry?.action === "write_off") return !!entry.writeOffReason && (entry.writeOffReason !== "other" || !!entry.reason.trim());
  return !entry?.comp || entry.comp.reason !== "other" || !!entry.comp.note.trim();
}
