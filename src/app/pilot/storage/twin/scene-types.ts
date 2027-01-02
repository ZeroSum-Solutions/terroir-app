import { z } from "zod";

import { cornersSchema, rowSchema, type Address, type Corners, type Row, type StorageLook } from "@/domains/pilot/storage/port";

/**
 * Runtime contracts for the Real-Photo 3D Cellar Cutout Twin.
 *
 * Kept strictly separate from `StorageUnit` so this works with zero database migration
 * conflicts while lane S owns `supabase/`. All wall coordinates are normalized in [0, 1]
 * (or ten-thousandths in `cornersSchema` for parity with `photo-fit.ts`).
 */

export const TWIN_SCENE_VERSION = 1 as const;
export const TWIN_MAX_ZONES = 12;

export const CONTAINER_KINDS = ["rack", "diamond", "fridge", "case", "barrel"] as const;
export type ContainerKind = (typeof CONTAINER_KINDS)[number];

export const CONTAINER_LABELS: Readonly<Record<ContainerKind, string>> = {
  rack: "Shelves & racks",
  diamond: "Diamond bins",
  fridge: "Wine fridge",
  case: "Wooden cases (OWC)",
  barrel: "Barrels & casks",
};

export const WALL_PLACEMENTS = ["straight", "left_turn", "right_turn", "opposite"] as const;
export type WallPlacement = (typeof WALL_PLACEMENTS)[number];

export const point2DSchema = z.strictObject({
  x: z.number().finite().min(-2).max(3),
  y: z.number().finite().min(-2).max(3),
});
export type Point2D = z.infer<typeof point2DSchema>;

export const barrelMetaSchema = z.strictObject({
  lotName: z.string().trim().min(1).max(80),
  vintage: z.string().trim().max(16),
  cooperage: z.string().trim().max(60),
  capacityLiters: z.number().positive().max(20_000),
  fillPercent: z.number().min(0).max(100),
  notes: z.string().trim().max(240),
});
export type BarrelMeta = z.infer<typeof barrelMetaSchema>;

export const caseMetaSchema = z.strictObject({
  sealed: z.boolean(),
  format: z.enum(["6x750ml", "12x750ml", "6x1500ml", "3x1500ml", "custom"]),
  lidOpen: z.boolean(),
  labelText: z.string().trim().max(80),
});
export type CaseMeta = z.infer<typeof caseMetaSchema>;

export const twinZoneSchema = z.strictObject({
  zoneId: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(60),
  kind: z.enum(CONTAINER_KINDS),
  bounds: z.strictObject({
    left: z.number().min(0).max(1),
    top: z.number().min(0).max(1),
    right: z.number().min(0).max(1),
    bottom: z.number().min(0).max(1),
  }).refine((b) => b.right > b.left + 0.02 && b.bottom > b.top + 0.02),
  rows: z.number().int().min(1).max(40),
  columns: z.number().int().min(1).max(40),
  depthLayers: z.number().int().min(1).max(3),
  pile: z.boolean(),
  holds: z.number().int().min(1).max(100),
});
export type TwinZone = z.infer<typeof twinZoneSchema>;

export const customPolygonSchema = z.strictObject({
  key: z.string().min(1).max(40),
  row: z.number().int().min(1).max(40),
  column: z.number().int().min(1).max(40),
  kind: z.enum(CONTAINER_KINDS),
  capacity: z.number().int().min(1).max(100),
  polygon: z.array(point2DSchema).min(3).max(16),
  photoCenter: point2DSchema.nullable(),
  observed: z.boolean(),
}).refine((item) => item.kind !== "case" || item.polygon.length === 4, {
  message: "Wooden case cutouts require four ordered corners.",
});
export type CustomPolygon = z.infer<typeof customPolygonSchema>;

export const snappedBottleSchema = z.strictObject({
  bottleId: z.string().min(1).max(64),
  place: z.number().int().min(1).max(3).nullable(),
});
export type SnappedBottle = z.infer<typeof snappedBottleSchema>;

export const bottleSnapshotSchema = z.strictObject({
  key: z.string().min(1).max(40),
  bottles: z.array(snappedBottleSchema).max(100),
});
export type BottleSnapshot = z.infer<typeof bottleSnapshotSchema>;

export const roomWallSchema = z.strictObject({
  wallId: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  placement: z.enum(WALL_PLACEMENTS),
  widthRatio: z.number().min(0.4).max(4),
  heightRatio: z.number().min(0.4).max(2.5),
  unitId: z.string().max(64).nullable(),
});
export type RoomWall = z.infer<typeof roomWallSchema>;

export const twinSettingsSchema = z.strictObject({
  kindOverride: z.enum(CONTAINER_KINDS).nullable(),
  /** Recess cavity depth relative to unit height (0.04..0.38). */
  recessDepth: z.number().min(0.04).max(0.38),
  /** Cutout threshold separating front frame dividers from cavities (0..1). */
  cutoutSensitivity: z.number().min(0).max(1),
  /** Eye camera distance relative to unit height for ray projection. */
  eyeDistance: z.number().min(0.7).max(4),
  /** Normalized capture camera center [ex, ey] on the wall plane (default [0.5, 0.5]). */
  eyeOffset: z.tuple([z.number().min(-1).max(2), z.number().min(-1).max(2)]),
  /** Frame edge feathering width in pixels on the cutout mask. */
  frameFeather: z.number().min(0).max(6),
});
export type TwinSettings = z.infer<typeof twinSettingsSchema>;

export const DEFAULT_TWIN_SETTINGS: TwinSettings = {
  kindOverride: null,
  recessDepth: 0.16,
  cutoutSensitivity: 0.48,
  eyeDistance: 1.85,
  eyeOffset: [0.5, 0.5],
  frameFeather: 2,
};

export const twinSceneDocumentSchema = z.strictObject({
  version: z.literal(TWIN_SCENE_VERSION),
  updatedAt: z.string(),
  corners: cornersSchema,
  cornersFromImport: z.boolean(),
  rowFingerprint: z.string().max(1200).nullable(),
  settings: twinSettingsSchema,
  zones: z.array(twinZoneSchema).max(TWIN_MAX_ZONES),
  customPolygons: z.array(customPolygonSchema).max(1200),
  barrels: z.record(z.string(), barrelMetaSchema),
  cases: z.record(z.string(), caseMetaSchema),
  walls: z.array(roomWallSchema).max(8),
  photoSnapshot: z.array(bottleSnapshotSchema).max(1200).nullable(),
});
export type TwinSceneDocument = z.infer<typeof twinSceneDocumentSchema>;

/** Sanitized export strips bottle IDs, unit IDs, filenames, and personal notes. */
export const sanitizedSceneExportSchema = z.strictObject({
  version: z.literal(TWIN_SCENE_VERSION),
  exportedAt: z.string(),
  corners: cornersSchema,
  cornersFromImport: z.boolean(),
  settings: twinSettingsSchema,
  studioRows: z.array(rowSchema).max(40).optional(),
  zones: z.array(twinZoneSchema).max(TWIN_MAX_ZONES),
  customPolygons: z.array(customPolygonSchema).max(1200),
  walls: z.array(roomWallSchema.omit({ unitId: true })).max(8),
});
export type SanitizedSceneExport = z.infer<typeof sanitizedSceneExportSchema>;

/** Resolved opening geometry ready for WebGL2 meshing, Canvas2D cutout masking, and 3D picking. */
export type OpeningGeometry = {
  key: string;
  row: number;
  column: number;
  /** Canonical storage address on the live `StorageUnit`, or null for synthetic/unmapped openings. */
  linkedAddress: { row: number; column: number } | null;
  kind: ContainerKind;
  zoneId: string | null;
  label: string;
  polygon: readonly Point2D[];
  center: Point2D;
  width: number;
  height: number;
  depthLayers: number;
  holds: number;
  pile: boolean;
  observed: boolean;
};

export type OpeningKey = `${number}/${number}`;
export const openingKeyOf = (row: number, column: number): OpeningKey => `${row}/${column}`;

export function containerKindFromLook(look: StorageLook): ContainerKind {
  if (look === "diamond") return "diamond";
  if (look === "fridge") return "fridge";
  if (look === "case") return "case";
  return "rack";
}

export type SceneBinding = {
  accountId: string;
  tenantId: string;
  unitId: string;
  mediaId: string;
};

export type SlotPlacementSummary = {
  address: Address;
  bottleId: string;
  producerName: string;
  wineName: string;
  vintageLabel: string;
  volumeMl: number;
};

export function createEmptyScene(corners: Corners, look: StorageLook, rowFingerprint: string | null = null): TwinSceneDocument {
  return {
    version: TWIN_SCENE_VERSION,
    updatedAt: new Date().toISOString(),
    corners,
    cornersFromImport: false,
    rowFingerprint,
    settings: { ...DEFAULT_TWIN_SETTINGS, kindOverride: look === "other" ? null : containerKindFromLook(look) },
    zones: [],
    customPolygons: [],
    barrels: {},
    cases: {},
    walls: [],
    photoSnapshot: null,
  };
}

export type RowGeometryInput = readonly Row[];
