import { z } from "zod";
import { exactBeginCountSchema, countSelectorKeys } from "./count-selector";
import { custodyId, custodyScopeSchema, expectedVersion, parseContract, sameScope, wholeMl } from "./contract";
import { countEntrySchema } from "./count-command";
import { physicalBottleSchema } from "./physical-command";

export const sealedSnapshotSchema = z.strictObject({
  lotId: custodyId, custodyLocationId: custodyId, packageCount: wholeMl,
  postingVersion: expectedVersion,
});
const displaySchema = z.strictObject({
  bottles: z.array(z.strictObject({ bottleId: custodyId, locationLabel: z.string().min(1).max(500), wineName: z.string().min(1).max(500) })).max(100),
  lots: z.array(z.strictObject({ lotId: custodyId, custodyLocationId: custodyId, locationLabel: z.string().min(1).max(500), wineName: z.string().min(1).max(500) })).max(100),
});
const countSessionFields = { kind: z.literal("count_session"), sessionId: custodyId, operationKey: custodyId,
  cutoff: z.string().datetime({ offset: true }), scope: custodyScopeSchema,
  bottles: z.array(physicalBottleSchema).max(100), lots: z.array(sealedSnapshotSchema).max(100),
  display: displaySchema.optional(), replayed: z.boolean().optional(),
};
export const countSessionSchema = z.union([
  z.strictObject({ version: z.literal(1), ...countSessionFields }),
  z.strictObject({ version: z.literal(2), ...countSessionFields, display: displaySchema, replayed: z.boolean(), selector: exactBeginCountSchema }),
]).superRefine((session, ctx) => {
  if (session.version === 2 && session.lots.some(lot => lot.packageCount > 1000)) ctx.addIssue({ code: "custom", message: "Exact cutoff exceeds supported count" });
  if (session.version === 2 && JSON.stringify(countSelectorKeys(session.selector)) !== JSON.stringify([
    ...session.bottles.map(bottle => `bottle:${bottle.bottleId}`), ...session.lots.map(lot => `lot:${lot.lotId}:${lot.custodyLocationId}`),
  ].sort())) ctx.addIssue({ code: "custom", message: "Exact selector does not match cutoff" });
  if (session.bottles.some((bottle) => bottle.tenantId !== session.scope.tenantId
    || bottle.venueId !== session.scope.venueId || bottle.status !== "open")
    || new Set(session.bottles.map((b) => b.bottleId)).size !== session.bottles.length
    || new Set(session.lots.map((lot) => `${lot.lotId}:${lot.custodyLocationId}`)).size !== session.lots.length
    || session.bottles.length + session.lots.length === 0 || session.bottles.length + session.lots.length > 100) {
    ctx.addIssue({ code: "custom", message: "Invalid count session snapshot" });
  }
  if (session.display && (session.display.bottles.length !== session.bottles.length
    || session.display.lots.length !== session.lots.length
    || new Set(session.display.bottles.map((row) => row.bottleId)).size !== session.bottles.length
    || session.display.bottles.some((row) => !session.bottles.some((bottle) => bottle.bottleId === row.bottleId))
    || new Set(session.display.lots.map((row) => `${row.lotId}:${row.custodyLocationId}`)).size !== session.lots.length
    || session.display.lots.some((row) => !session.lots.some((lot) => lot.lotId === row.lotId && lot.custodyLocationId === row.custodyLocationId)))) {
    ctx.addIssue({ code: "custom", message: "Invalid count display identities" });
  }
});
const sealedEntrySchema = z.strictObject({
  lotId: custodyId, custodyLocationId: custodyId, expectedPostingVersion: expectedVersion,
  expectedPackages: wholeMl.max(1000), targetPackages: wholeMl.max(1000), note: z.string().max(500).nullable(),
});
export const countSessionCommandSchema = z.strictObject({
  version: z.literal(2), kind: z.literal("physical_count"), ...custodyScopeSchema.shape,
  operationKey: custodyId, sessionId: custodyId,
  entries: z.array(countEntrySchema).max(100), sealedEntries: z.array(sealedEntrySchema).max(100),
}).superRefine((command, ctx) => {
  if ((!command.entries.length && !command.sealedEntries.length) || command.entries.length + command.sealedEntries.length > 100
    || new Set(command.entries.map((e) => e.bottleId)).size !== command.entries.length
    || new Set(command.sealedEntries.map((e) => `${e.lotId}:${e.custodyLocationId}`)).size !== command.sealedEntries.length) {
    ctx.addIssue({ code: "custom", message: "Invalid count entries" });
  }
}).transform((command) => ({ ...command,
  entries: [...command.entries].sort((a, b) => a.bottleId.localeCompare(b.bottleId)),
  sealedEntries: [...command.sealedEntries].sort((a, b) => a.lotId.localeCompare(b.lotId) || a.custodyLocationId.localeCompare(b.custodyLocationId)),
}));
export type CountSession = z.infer<typeof countSessionSchema>;
export type CountSessionCommand = z.infer<typeof countSessionCommandSchema>;
export function canonicalCountSessionPayload(value: unknown): string {
  return JSON.stringify(parseContract(countSessionCommandSchema, value));
}
export const countSessionReceiptSchema = z.strictObject({
  version: z.literal(2), kind: z.literal("physical_count"), ...custodyScopeSchema.shape,
  operationKey: custodyId, sessionId: custodyId, canonicalPayload: z.string(), replayed: z.boolean(),
  entries: z.array(z.strictObject({ entryOrdinal: z.number().int().min(0).max(99), eventId: custodyId, postState: physicalBottleSchema })).max(100),
  sealedEntries: z.array(z.strictObject({ entryOrdinal: z.number().int().min(0).max(99), eventId: custodyId,
    lotId: custodyId, custodyLocationId: custodyId, packageCount: wholeMl, postingVersion: expectedVersion })).max(100),
});
export function matchCountSessionReceipt(value: unknown, receipt: unknown): boolean {
  try {
    const command = parseContract(countSessionCommandSchema, value);
    const result = parseContract(countSessionReceiptSchema, receipt);
    const events = [...result.entries, ...result.sealedEntries].map((entry) => entry.eventId);
    if (!sameScope(command, result) || result.operationKey !== command.operationKey
      || result.sessionId !== command.sessionId || result.canonicalPayload !== canonicalCountSessionPayload(command)
      || result.entries.length !== command.entries.length || result.sealedEntries.length !== command.sealedEntries.length
      || new Set(events).size !== events.length) return false;
    return result.entries.every((entry, index) => {
      const wanted = command.entries[index];
      const expected = parseContract(physicalBottleSchema, {
        tenantId: command.tenantId, venueId: command.venueId, bottleId: wanted.bottleId,
        lotId: wanted.lotId, wineId: wanted.wineId, capturedCapacityMl: wanted.capturedCapacityMl,
        remainingMl: wanted.targetRemainingMl, stateVersion: wanted.expectedVersion + 1, status: "open",
      });
      return entry.entryOrdinal === index && JSON.stringify(expected) === JSON.stringify(entry.postState);
    }) && result.sealedEntries.every((entry, index) => {
      const wanted = command.sealedEntries[index];
      return entry.entryOrdinal === index && entry.lotId === wanted.lotId
        && entry.custodyLocationId === wanted.custodyLocationId && entry.packageCount === wanted.targetPackages
        && entry.postingVersion === wanted.expectedPostingVersion + (wanted.targetPackages === wanted.expectedPackages ? 0 : 1);
    });
  } catch { return false; }
}
