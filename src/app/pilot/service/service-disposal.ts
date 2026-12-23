import type { ServiceCommand } from "@/domains/custody/physical-command";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { lossNoteSchema, type DisposalCommand, type DisposalInput, type WriteOffReason } from "@/domains/custody/write-off";

/** A sealed bottle that is gone: written off, or sold without being opened here. */
export type DisposalKind = "write_off" | "sell_bottle";
export const DISPOSAL_KINDS: readonly DisposalKind[] = ["write_off", "sell_bottle"];
export const DISPOSAL_NAME: Record<DisposalKind, string> = { write_off: "Write off", sell_bottle: "Sold whole" };

/** What the confirm step shows. It lives only on this page: `row` is the bottle exactly as it was named there. */
export type DisposalChoice = { operationKey: string; kind: DisposalKind; row: LocatedBottle; reason: WriteOffReason | ""; note: string };

/** Anything Service can have sent about one bottle. */
export type SentCommand = ServiceCommand | DisposalCommand;
export function sentCommand(request: PhysicalRequest | null | undefined): SentCommand | null {
  return request?.action === "service" || request?.action === "write_off" ? request.command : null;
}
/** Both kinds of command have an "undo"; only a whole bottle's says which state it goes back to. */
export function isDisposal(command: SentCommand): command is DisposalCommand {
  return command.kind === "write_off" || command.kind === "sell_bottle" || "restoreStatus" in command;
}
/** The write-off or sale that was sent for this bottle, if that is what was sent. */
export function goneCommand(command: SentCommand | null, bottleId: string | null): Exclude<DisposalCommand, { kind: "undo" }> | null {
  return command && command.bottleId === bottleId && isDisposal(command) && command.kind !== "undo" ? command : null;
}

/** The database refuses these without an answer the page can act on, so such a note would stay unanswered for good:
    control characters other than tabs and line breaks, and half of a character pair. */
const UNSTORABLE = /[^\P{Cc}\t\n\r]|\p{Cs}/u;
const VISIBLE = /[^\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}]/u;

/** What still has to be filled in before this can be sent, in words for the person filling it in. */
export function disposalMissing({ kind, reason, note }: DisposalChoice): string {
  if (kind === "sell_bottle") return "";
  if (!reason) return "Choose a reason first.";
  if (!note.trim()) return reason === "other" ? "Say what happened first." : "";
  return UNSTORABLE.test(note) ? "The note has a character that can’t be saved. Clear the note and type it again."
    : !VISIBLE.test(note) ? "The note has nothing readable in it. Clear the note and type it again." : "";
}

/** The bottle is no longer the one the confirm step names, in the place it names. */
export function disposalOutdated({ row }: DisposalChoice, now: LocatedBottle): boolean {
  return row.bottle.stateVersion !== now.bottle.stateVersion || row.bottle.status !== now.bottle.status
    || row.bottle.remainingMl !== now.bottle.remainingMl || row.custodyLocationId !== now.custodyLocationId;
}

export function disposalInput({ operationKey, kind, reason, note }: DisposalChoice): DisposalInput {
  if (kind === "sell_bottle") return { operationKey, kind };
  if (!reason) throw new Error("reason_required");
  return { operationKey, kind, reason, note: lossNoteSchema.parse(note.trim() || null) };
}
