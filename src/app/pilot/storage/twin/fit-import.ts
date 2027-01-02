import { z } from "zod";

import { cornersSchema, type Corners } from "@/domains/pilot/storage/port";
import { WHOLE } from "../photo-fit";
import type { ContainerKind, CustomPolygon, Point2D } from "./scene-types";

/**
 * Safe importer for `cellar-from-photo` `fit.json` outputs.
 *
 * Security & geometry contract:
 *  - Drops `source` (which may hold local machine paths) and free-form warnings on parse.
 *  - Enforces unique row/column keys in [1..40] (refusing silent clamping collisions).
 *  - Validates projected corners against `cornersSchema` so persistence never rejects an import.
 *  - Preserves normalized camera eye offset `(ex, ey, ez)` for off-center perspective shots.
 */

const mat3x3 = z.tuple([
  z.tuple([z.number(), z.number(), z.number()]),
  z.tuple([z.number(), z.number(), z.number()]),
  z.tuple([z.number(), z.number(), z.number()]),
]);

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

const cameraShotSchema = z.object({
  K: mat3x3.optional(),
  R: mat3x3.optional(),
  t: vec3.optional(),
  C: vec3.optional(),
  image_size: z.tuple([z.number().positive(), z.number().positive()]),
});

const pxCoordSchema = z.tuple([z.number().finite(), z.number().finite()]);

const binSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.string().max(40).optional(),
  x: z.number().finite(),
  z: z.number().finite(),
  capacity: z.number().int().min(1).max(100).optional(),
  px: z.union([pxCoordSchema, z.record(z.string(), pxCoordSchema.nullable())]).nullable().optional(),
  visible: z.boolean().optional(),
});

const ambiguousItemSchema = z.union([z.string(), z.record(z.string(), z.unknown())]);

const fitFileSchema = z.object({
  version: z.union([z.number(), z.string()]).optional(),
  primary_shot: z.string().optional(),
  rack: z.object({
    type: z.string(),
    params: z.record(z.string(), z.unknown()).optional(),
    ambiguous: z.array(ambiguousItemSchema).optional(),
    observed: z.record(z.string(), z.unknown()).optional(),
  }),
  scale_source: z.string().optional(),
  camera: z.record(z.string(), cameraShotSchema).optional(),
  bins: z.array(binSchema).max(1200).optional(),
});

export type FitImportSummary = {
  rackType: string;
  containerKind: ContainerKind;
  corners: Corners;
  polygons: CustomPolygon[];
  eyeDistance: number;
  eyeOffset: [number, number];
  mixedCapacityRows: number[];
  ambiguousNotes: string[];
  scaleSource: string;
  unobservedCount: number;
};

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

function parseRowColumn(binId: string, fallbackIndex: number): { row: number; column: number } | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(binId.trim());
  if (match) {
    const letters = match[1].toUpperCase();
    let row = 0;
    for (let i = 0; i < letters.length; i += 1) row = row * 26 + (letters.charCodeAt(i) - 64);
    const column = Number(match[2]);
    if (row < 1 || row > 40 || column < 1 || column > 40) return null;
    return { row, column };
  }
  const row = Math.floor(fallbackIndex / 20) + 1;
  const column = (fallbackIndex % 20) + 1;
  if (row > 40 || column > 40) return null;
  return { row, column };
}

function projectCameraPoint(shot: z.infer<typeof cameraShotSchema>, worldX: number, worldZ: number): Point2D | null {
  if (!shot.K || !shot.R || !shot.t) return null;
  const [K, R, t] = [shot.K, shot.R, shot.t];
  const camX = R[0][0] * worldX + R[0][2] * worldZ + t[0];
  const camY = R[1][0] * worldX + R[1][2] * worldZ + t[1];
  const camZ = R[2][0] * worldX + R[2][2] * worldZ + t[2];
  if (camZ <= 1e-5) return null;
  const u = (K[0][0] * camX + K[0][1] * camY + K[0][2] * camZ) / camZ;
  const v = (K[1][0] * camX + K[1][1] * camY + K[1][2] * camZ) / camZ;
  return { x: u / shot.image_size[0], y: v / shot.image_size[1] };
}

const DEFAULT_CORNERS: Corners = [
  { x: 500, y: 500 },
  { x: 9500, y: 500 },
  { x: 9500, y: 9500 },
  { x: 500, y: 9500 },
];

export function parseFitJson(
  rawText: string,
  photoAspect?: { width: number; height: number },
): { ok: true; value: FitImportSummary } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "This file is not valid JSON." };
  }
  const parsed = fitFileSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: "This JSON does not match the cellar fit format." };

  const data = parsed.data;
  const bins = data.bins ?? [];
  if (bins.length === 0) return { ok: false, error: "This fit abstained or contains no bins to map." };

  const shotKey = data.primary_shot && data.camera?.[data.primary_shot]
    ? data.primary_shot
    : data.camera?.single
      ? "single"
      : data.camera
        ? Object.keys(data.camera)[0]
        : undefined;
  const shot = shotKey && data.camera ? data.camera[shotKey] : undefined;
  if (shot && photoAspect) {
    const fitRatio = shot.image_size[0] / shot.image_size[1];
    const photoRatio = photoAspect.width / photoAspect.height;
    if (Math.abs(fitRatio - photoRatio) / Math.max(photoRatio, 0.1) > 0.12) {
      return { ok: false, error: "This fit belongs to a photo with different proportions." };
    }
  }

  const resolveBinPx = (px: z.infer<typeof binSchema>["px"]): [number, number] | null => {
    if (!px) return null;
    if (Array.isArray(px)) return px;
    if (shotKey && px[shotKey]) return px[shotKey];
    for (const val of Object.values(px)) {
      if (val) return val;
    }
    return null;
  };

  const isDiamond = data.rack.type.toLowerCase().includes("diamond");
  const containerKind: ContainerKind = isDiamond ? "diamond" : "rack";
  const params = data.rack.params ?? {};
  const rawW = typeof params.diamond_width === "number" ? params.diamond_width : typeof params.W === "number" ? params.W : typeof params.cell_width === "number" ? params.cell_width : null;
  const rawH = typeof params.diamond_height === "number" ? params.diamond_height : typeof params.H === "number" ? params.H : typeof params.cell_height === "number" ? params.cell_height : null;
  const halfW = rawW !== null ? rawW * 0.46 : 0.14;
  const halfH = rawH !== null ? rawH * 0.46 : 0.3;

  const xs = bins.map((b) => b.x);
  const zs = bins.map((b) => b.z);
  const minX = Math.min(...xs) - halfW;
  const maxX = Math.max(...xs) + halfW;
  const minZ = Math.min(...zs) - halfH;
  const maxZ = Math.max(...zs) + halfH;
  const spanX = Math.max(maxX - minX, 0.1);
  const spanZ = Math.max(maxZ - minZ, 0.1);

  let corners: Corners = DEFAULT_CORNERS;
  const hasFullCamera = Boolean(shot?.K && shot?.R && shot?.t);
  if (shot && hasFullCamera) {
    const tl = projectCameraPoint(shot, minX, maxZ);
    const tr = projectCameraPoint(shot, maxX, maxZ);
    const br = projectCameraPoint(shot, maxX, minZ);
    const bl = projectCameraPoint(shot, minX, minZ);
    if (tl && tr && br && bl) {
      const toTenK = (p: Point2D) => ({
        x: Math.round(Math.min(Math.max(p.x * WHOLE, -WHOLE), 2 * WHOLE)),
        y: Math.round(Math.min(Math.max(p.y * WHOLE, -WHOLE), 2 * WHOLE)),
      });
      const candidate = cornersSchema.safeParse([toTenK(tl), toTenK(tr), toTenK(br), toTenK(bl)]);
      if (!candidate.success) return { ok: false, error: "The fitted wall corners fold over themselves and cannot be mapped." };
      corners = candidate.data;
    }
  } else if (shot) {
    // Pixel-only fit without full K/R/t: calibrate outer corners from observed bin pixel centers.
    const measured = bins
      .map((b) => resolveBinPx(b.px))
      .filter((pt): pt is [number, number] => pt !== null)
      .map((pt) => ({ x: pt[0] / shot.image_size[0], y: pt[1] / shot.image_size[1] }));
    if (measured.length === 0) return { ok: false, error: "This fit has neither camera matrices nor observed pixel positions." };
    const pad = 0.08;
    const minPx = Math.max(0, Math.min(...measured.map((p) => p.x)) - pad);
    const maxPx = Math.min(1, Math.max(...measured.map((p) => p.x)) + pad);
    const minPy = Math.max(0, Math.min(...measured.map((p) => p.y)) - pad);
    const maxPy = Math.min(1, Math.max(...measured.map((p) => p.y)) + pad);
    const candidate = cornersSchema.safeParse([
      { x: Math.round(minPx * WHOLE), y: Math.round(minPy * WHOLE) },
      { x: Math.round(maxPx * WHOLE), y: Math.round(minPy * WHOLE) },
      { x: Math.round(maxPx * WHOLE), y: Math.round(maxPy * WHOLE) },
      { x: Math.round(minPx * WHOLE), y: Math.round(maxPy * WHOLE) },
    ]);
    if (candidate.success) corners = candidate.data;
  }

  const seenKeys = new Set<string>();
  const rowCapacities = new Map<number, Set<number>>();
  let unobservedCount = 0;
  const polygons: CustomPolygon[] = [];

  for (let idx = 0; idx < bins.length; idx += 1) {
    const bin = bins[idx];
    const rc = parseRowColumn(bin.id, idx);
    if (!rc) return { ok: false, error: `Bin "${bin.id}" exceeds the supported 40×40 grid limits.` };
    const key = `${rc.row}/${rc.column}`;
    if (seenKeys.has(key)) return { ok: false, error: `Duplicate bin position "${bin.id}" (${key}) in fit file.` };
    seenKeys.add(key);

    const cap = bin.capacity ?? (isDiamond ? 12 : 1);
    const capSet = rowCapacities.get(rc.row) ?? new Set<number>();
    capSet.add(cap);
    rowCapacities.set(rc.row, capSet);

    const cx = clamp01((bin.x - minX) / spanX);
    const cy = clamp01(1 - (bin.z - minZ) / spanZ);
    const rx = clamp01(halfW / spanX);
    const ry = clamp01(halfH / spanZ);
    const binKind = (bin.kind ?? "").toLowerCase();

    let polygon: Point2D[];
    if (binKind.includes("triangle")) {
      const pointDown = binKind.includes("bottom") || binKind.includes("down");
      polygon = pointDown
        ? [{ x: clamp01(cx - rx), y: clamp01(cy - ry * 0.6) }, { x: clamp01(cx + rx), y: clamp01(cy - ry * 0.6) }, { x: cx, y: clamp01(cy + ry * 0.6) }]
        : [{ x: clamp01(cx - rx), y: clamp01(cy + ry * 0.6) }, { x: clamp01(cx + rx), y: clamp01(cy + ry * 0.6) }, { x: cx, y: clamp01(cy - ry * 0.6) }];
    } else if (isDiamond) {
      polygon = [
        { x: cx, y: clamp01(cy - ry) },
        { x: clamp01(cx + rx), y: cy },
        { x: cx, y: clamp01(cy + ry) },
        { x: clamp01(cx - rx), y: cy },
      ];
    } else {
      polygon = [
        { x: clamp01(cx - rx), y: clamp01(cy - ry) },
        { x: clamp01(cx + rx), y: clamp01(cy - ry) },
        { x: clamp01(cx + rx), y: clamp01(cy + ry) },
        { x: clamp01(cx - rx), y: clamp01(cy + ry) },
      ];
    }

    const binPx = resolveBinPx(bin.px);
    const photoCenter = binPx && shot ? { x: binPx[0] / shot.image_size[0], y: binPx[1] / shot.image_size[1] } : null;
    const observed = bin.visible !== false && photoCenter !== null;
    if (!observed) unobservedCount += 1;

    polygons.push({ key, row: rc.row, column: rc.column, kind: containerKind, capacity: cap, polygon, photoCenter, observed });
  }

  const mixedCapacityRows = [...rowCapacities.entries()].filter(([, caps]) => caps.size > 1).map(([r]) => r).sort((a, b) => a - b);
  const eyeDistance = shot?.C ? Math.min(Math.max(Math.abs(shot.C[1]) / spanZ, 0.8), 3.6) : 1.85;
  const eyeOffset: [number, number] = shot?.C
    ? [Math.min(Math.max((shot.C[0] - minX) / spanX, -0.8), 1.8), Math.min(Math.max(1 - (shot.C[2] - minZ) / spanZ, -0.8), 1.8)]
    : [0.5, 0.5];
  const ambiguousNotes = (data.rack.ambiguous ?? []).map((item) => {
    if (typeof item === "string") return item;
    const param = typeof item.param === "string" ? item.param : "geometry";
    const rule = typeof item.rule === "string" ? item.rule : "ambiguous";
    return `${param}: ${rule}`;
  });

  return {
    ok: true,
    value: {
      rackType: data.rack.type,
      containerKind,
      corners,
      polygons,
      eyeDistance,
      eyeOffset,
      mixedCapacityRows,
      ambiguousNotes,
      scaleSource: data.scale_source ?? "uncalibrated",
      unobservedCount,
    },
  };
}
