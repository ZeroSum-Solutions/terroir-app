import { z } from "zod";
import { correctionCommandSchema } from "./correct";
import { receiveCommandSchema, canonicalCommand } from "./receipt-command";
import { hashCanonicalPayload, type CanonicalJson } from "./canonical-json";
import { ReceivingError } from "./errors";
import { interpretCommitOutcome, type ReceivePorts, type ReceiveOutcome } from "./receive";

export const replacementCommandSchema = correctionCommandSchema.extend({
  approvalId: receiveCommandSchema.shape.approvalId, packageId: receiveCommandSchema.shape.packageId,
  packageCount: receiveCommandSchema.shape.packageCount, packageVolumeMl: receiveCommandSchema.shape.packageVolumeMl,
});
export type ReplacementCommand = z.infer<typeof replacementCommandSchema>;
export async function replaceReceipt(command: ReplacementCommand, ports: ReceivePorts): Promise<ReceiveOutcome> {
  const decision = await ports.authority.decide({ actorId: command.actorId, businessId: command.businessId, venueId: command.venueId, required: ["can_receive", "can_correct"] });
  if (!decision.allowed) throw new ReceivingError("STOCK_PERMISSION_DENIED");
  const target = await ports.ledger.resolveReceiveTarget(command, command.packageId);
  if (target && target.packageVolumeMl !== command.packageVolumeMl) throw new ReceivingError("STOCK_COMMAND_INVALID");
  const receive = canonicalCommand({ ...command, unitKind: "package", cost: null });
  const canonical: CanonicalJson = { ...(receive as Record<string, CanonicalJson>), kind: "replace", receipt_id: command.receiptId, reason: command.reason };
  return interpretCommitOutcome(await ports.ledger.commitReceipt({ businessId: command.businessId, venueId: command.venueId,
    operationKey: command.operationKey, command: canonical,
    payloadSha256: hashCanonicalPayload([1, command.businessId.toLowerCase(), command.venueId.toLowerCase(), command.actorId.toLowerCase(), canonical]) }));
}
