import { z } from "zod";
import { stockWorkspaceSchema } from "@/domains/custody/stock-read";

/** Shapes kept beside the venue workspace. The venue itself stays a strict StockWorkspace. */
const id = z.string().min(1);
const year = z.number().int().min(1000).max(9999);

export const slotSchema = z.strictObject({ slotId: id, label: z.string().min(1), wineId: id.nullable() });
export const shelfSchema = z.strictObject({ shelfId: id, placeId: id, label: z.string().min(1), slots: z.array(slotSchema) });

export const deliveryLineSchema = z.strictObject({
  lineId: id, wineId: id, lotId: id, placeId: id, packages: z.number().int().min(1),
  vintage: z.strictObject({ stated: year.nullable(), uncertain: z.boolean() }),
});
export const deliverySchema = z.strictObject({
  deliveryId: id, reference: z.string().min(1), supplier: z.string().min(1),
  status: z.enum(["waiting", "received", "not_now", "undone"]),
  lines: z.array(deliveryLineSchema).min(1), receivedAt: z.number().nullable(),
});

export const countSessionSchema = z.strictObject({
  countId: id, placeId: id, shelfId: id,
  entries: z.record(z.string(), z.number().int().min(0)),
  status: z.enum(["open", "saved"]), savedAt: z.number().nullable(),
});

export const collectorBottleSchema = z.strictObject({
  bottleId: id, wineId: id, place: z.string().min(1),
  window: z.strictObject({ from: year, to: year, source: z.string().min(1), sourceDate: z.string().min(1) }),
  styles: z.array(z.string()),
  position: z.string().regex(/^[AB][1-3]$/).optional(),
});
export const collectorCellarSchema = z.strictObject({ ownerLabel: z.string().min(1), bottles: z.array(collectorBottleSchema) });

export const operationSchema = z.strictObject({
  operationId: id, kind: z.enum(["receive", "open", "pour", "count", "serve", "add"]), at: z.number(),
  cellarBottle: collectorBottleSchema.optional(),
  summary: z.string(), ref: id, undone: z.boolean(),
});

export const undoSnapshotSchema = z.strictObject({ venue: stockWorkspaceSchema, delivery: deliverySchema, count: countSessionSchema, collector: collectorCellarSchema });

export const demoStateSchema = z.strictObject({
  version: z.literal(1),
  venue: stockWorkspaceSchema,
  shelves: z.array(shelfSchema),
  delivery: deliverySchema,
  count: countSessionSchema,
  otherCounts: z.array(countSessionSchema).optional(),
  collector: collectorCellarSchema,
  log: z.array(operationSchema),
  undo: z.strictObject({ operationId: id, before: undoSnapshotSchema, expiresAt: z.number() }).nullable(),
});

export type Slot = z.infer<typeof slotSchema>;
export type Shelf = z.infer<typeof shelfSchema>;
export type DeliveryLine = z.infer<typeof deliveryLineSchema>;
export type Delivery = z.infer<typeof deliverySchema>;
export type CountSession = z.infer<typeof countSessionSchema>;
export type CollectorBottle = z.infer<typeof collectorBottleSchema>;
export type CollectorCellar = z.infer<typeof collectorCellarSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type UndoSnapshot = z.infer<typeof undoSnapshotSchema>;
export type DemoState = z.infer<typeof demoStateSchema>;

/** Returns null when the value is not a whole, valid demo state. */
export function parseDemoState(value: unknown): DemoState | null {
  const parsed = demoStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
