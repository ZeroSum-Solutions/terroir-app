import type { CustodyScope } from "@/domains/custody/contract";
import { serviceReceiptSchema, type ServiceCommand } from "@/domains/custody/physical-command";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { BottleForm } from "@/domains/custody/service-form";
import { createPourCompCommand, type DisposalCommand } from "@/domains/custody/write-off";

/** A command that changes one bottle: an ordinary service entry, a write-off, a whole-bottle sale or an undo. */
export type BottleCommand = ServiceCommand | DisposalCommand;
export function bottleCommand(journal: PhysicalJournal | null): BottleCommand | null {
  return journal?.request.action === "service" || journal?.request.action === "write_off" ? journal.request.command : null;
}

/** The command says exactly what this entry says. An entry edited after it was sent is a different one. */
export function entryMatchesCommand(draft: BottleForm, command: BottleCommand | null): boolean {
  if (!command || command.bottleId !== draft.bottle.bottleId || command.expectedVersion !== draft.bottle.stateVersion || command.kind !== draft.action) return false;
  if (command.kind === "open") return command.preservationMethod === draft.preservationMethod;
  if (command.kind === "pour") return command.amountMl === Number(draft.amount);
  if (command.kind === "waste") return command.amountMl === Number(draft.amount) && command.reason === draft.reason.trim();
  if (command.kind === "write_off") return command.reason === draft.writeOffReason && (command.note ?? "") === draft.reason.trim();
  return true;
}

/**
 * How far marking a pour as on the house has got. It names a recorded pour, so the pour is sent first and marked after.
 * `with-pour`: the pour itself isn't recorded. From `unsent` on it is, whatever happens to the marking.
 */
export type CompStage = "with-pour" | "unsent" | "waiting" | "refused" | "saved";
export function compStage(entry: BottleForm | undefined, journal: PhysicalJournal | null): CompStage | null {
  if (!entry?.comp) return null;
  if (journal?.request.action === "comp" && journal.request.operationKey === entry.comp.operationKey) {
    return journal.status === "confirmed" ? "saved" : journal.status === "stale" || journal.status === "conflict" ? "refused" : "waiting";
  }
  return journal?.status === "confirmed" && entryMatchesCommand(entry, bottleCommand(journal)) ? "unsent" : "with-pour";
}
/** The pour is recorded but it isn't settled whether it is on the house, so the entry must not be dropped or replaced. */
export function compUnsettled(entry: BottleForm | undefined, journal: PhysicalJournal | null): boolean {
  return ["unsent", "waiting", "refused"].includes(compStage(entry, journal) ?? "");
}
/** The last request proves this entry is in the database. */
export function entryRecorded(entry: BottleForm, journal: PhysicalJournal | null): boolean {
  const stage = compStage(entry, journal);
  return stage ? stage !== "with-pour" : journal?.status === "confirmed" && entryMatchesCommand(entry, bottleCommand(journal));
}

/** Marks the pour the last receipt proves, with the key chosen before it was sent. Null unless that pour is this entry. */
export function compRequest(entry: BottleForm, journal: PhysicalJournal | null, actorUserId: string, scope: CustodyScope): PhysicalRequest | null {
  if (!entry.comp || compStage(entry, journal) !== "unsent" || journal?.request.action !== "service") return null;
  const { command } = journal.request, receipt = serviceReceiptSchema.parse(journal.receipt);
  const { operationKey, reason, note } = entry.comp;
  const before = { ...receipt.postState, remainingMl: command.expectedRemainingMl, stateVersion: command.expectedVersion, status: command.expectedStatus };
  return { version: 1, actorUserId, scope, operationKey, action: "comp", command: createPourCompCommand(
    { eventId: receipt.eventId, bottleId: command.bottleId, kind: command.kind, before, after: receipt.postState }, scope, { operationKey, reason, note: note.trim() || null }) };
}

/** Everything a person must choose first is there. The database checks again. */
export function entryComplete(entry: BottleForm | undefined): boolean {
  if (entry?.action === "write_off") return !!entry.writeOffReason && (entry.writeOffReason !== "other" || !!entry.reason.trim());
  return !entry?.comp || entry.comp.reason !== "other" || !!entry.comp.note.trim();
}
