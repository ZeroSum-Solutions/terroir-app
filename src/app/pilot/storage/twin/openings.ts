import { hasSlot, type Row, type StorageLook } from "@/domains/pilot/storage/port";
import {
  containerKindFromLook,
  openingKeyOf,
  type ContainerKind,
  type CustomPolygon,
  type OpeningGeometry,
  type Point2D,
  type TwinZone,
} from "./scene-types";

/**
 * Generates exact 2D opening polygons in normalized wall space [0, 1]^2 for every
 * physical storage family (shelves/racks, diamond bins, wine fridges, wooden cases, barrels)
 * and enforces strict canonical ledger slot mapping (`linkedAddress`) so synthetic or
 * imported openings never crash `OpeningSheet` or target an unrelated slot.
 */

const clampRange = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

export function rowLayoutFingerprint(rows: readonly Row[]): string {
  return rows.map((r) => `${r.columns}:${r.holds}:${r.pile ? 1 : 0}:${r.height}:${r.missing.join(".")}`).join("|");
}

function rectPolygon(left: number, top: number, right: number, bottom: number): Point2D[] {
  return [
    { x: left, y: top },
    { x: right, y: top },
    { x: right, y: bottom },
    { x: left, y: bottom },
  ];
}

function diamondPolygon(
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  bounds: { left: number; top: number; right: number; bottom: number },
): Point2D[] {
  return [
    { x: clampRange(cx, bounds.left, bounds.right), y: clampRange(cy - halfH, bounds.top, bounds.bottom) },
    { x: clampRange(cx + halfW, bounds.left, bounds.right), y: clampRange(cy, bounds.top, bounds.bottom) },
    { x: clampRange(cx, bounds.left, bounds.right), y: clampRange(cy + halfH, bounds.top, bounds.bottom) },
    { x: clampRange(cx - halfW, bounds.left, bounds.right), y: clampRange(cy, bounds.top, bounds.bottom) },
  ];
}

function circlePolygon(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  bounds: { left: number; top: number; right: number; bottom: number },
  sides = 12,
): Point2D[] {
  return Array.from({ length: sides }, (_, idx) => {
    const theta = (idx / sides) * Math.PI * 2;
    return {
      x: clampRange(cx + Math.cos(theta) * rx, bounds.left, bounds.right),
      y: clampRange(cy + Math.sin(theta) * ry, bounds.top, bounds.bottom),
    };
  });
}

function polygonBounds(poly: readonly Point2D[]) {
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  let sx = 0; let sy = 0;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    sx += p.x; sy += p.y;
  }
  const n = Math.max(poly.length, 1);
  return { center: { x: sx / n, y: sy / n }, width: Math.max(maxX - minX, 0.005), height: Math.max(maxY - minY, 0.005) };
}

function canonicalAddress(rows: readonly Row[], row: number, column: number): { row: number; column: number } | null {
  const target = rows[row - 1];
  if (!target) return null;
  const place = target.pile ? null : 1;
  return hasSlot(rows, { row, column, place }) ? { row, column } : null;
}

function buildRowsGeometry(
  rows: readonly Row[],
  kind: ContainerKind,
  bounds: { left: number; top: number; right: number; bottom: number },
  zoneId: string | null,
  linkToUnitRows: readonly Row[] | null,
  depthOverride: number | null = null,
  rowOffset = 0,
): OpeningGeometry[] {
  const totalHeight = Math.max(rows.reduce((sum, r) => sum + r.height, 0), 1);
  const bw = Math.max(bounds.right - bounds.left, 0.01);
  const bh = Math.max(bounds.bottom - bounds.top, 0.01);
  const out: OpeningGeometry[] = [];
  let cursor = 0;

  rows.forEach((row, idx) => {
    const topFrac = cursor / totalHeight;
    const botFrac = (cursor + row.height) / totalHeight;
    cursor += row.height;
    const rowTop = bounds.top + topFrac * bh;
    const rowBot = bounds.top + botFrac * bh;
    const rowH = rowBot - rowTop;
    const colW = bw / row.columns;
    const rowNum = rowOffset + idx + 1;

    for (let col = 1; col <= row.columns; col += 1) {
      if (row.missing.includes(col)) continue;
      const key = openingKeyOf(rowNum, col);
      let polygon: Point2D[];
      if (kind === "diamond") {
        // Keep column centers aligned with `photo-fit.ts` while drawing true rhombic diamond geometry.
        const cx = bounds.left + (col - 0.5) * colW;
        const cy = (rowTop + rowBot) * 0.5;
        polygon = diamondPolygon(cx, cy, colW * 0.46, rowH * 0.54, bounds);
      } else if (kind === "barrel") {
        const cx = bounds.left + (col - 0.5) * colW;
        const cy = (rowTop + rowBot) * 0.5;
        polygon = circlePolygon(cx, cy, colW * 0.42, rowH * 0.42, bounds, 12);
      } else {
        const padX = kind === "case" ? colW * 0.06 : colW * 0.09;
        const padY = kind === "case" ? rowH * 0.06 : rowH * 0.1;
        const l = bounds.left + (col - 1) * colW + padX;
        const r = bounds.left + col * colW - padX;
        polygon = rectPolygon(l, rowTop + padY, r, rowBot - padY);
      }
      const stats = polygonBounds(polygon);
      const labelPrefix = kind === "barrel" ? "Barrel" : kind === "case" ? "Case" : kind === "diamond" ? "Bin" : "Slot";
      const depthLayers = depthOverride !== null
        ? Math.min(Math.max(depthOverride, 1), 3)
        : row.pile ? 1 : Math.min(Math.max(row.holds, 1), 3);

      out.push({
        key,
        row: rowNum,
        column: col,
        linkedAddress: linkToUnitRows ? canonicalAddress(linkToUnitRows, rowNum, col) : null,
        kind,
        zoneId,
        label: `${labelPrefix} R${rowNum}·C${col}`,
        polygon,
        center: stats.center,
        width: stats.width,
        height: stats.height,
        depthLayers,
        holds: row.holds,
        pile: row.pile,
        observed: true,
      });
    }
  });
  return out;
}

/**
 * Resolves all openings for a wall from custom `fit.json` polygons, multi-zone cutouts,
 * or the storage unit's canonical rows.
 *
 * Synthetic zones and imported `fit.json` bins intentionally set `linkedAddress = null`
 * so they never target unrelated live slots or crash `OpeningSheet`.
 */
export function buildOpeningGeometries(
  rows: readonly Row[],
  look: StorageLook,
  options: {
    kindOverride?: ContainerKind | null;
    zones?: readonly TwinZone[];
    customPolygons?: readonly CustomPolygon[];
  } = {},
): OpeningGeometry[] {
  if (options.customPolygons && options.customPolygons.length > 0) {
    return options.customPolygons.map((item) => {
      const stats = polygonBounds(item.polygon);
      const labelPrefix = item.kind === "barrel" ? "Barrel" : item.kind === "case" ? "Case" : item.kind === "diamond" ? "Bin" : "Slot";
      return {
        key: item.key,
        row: item.row,
        column: item.column,
        linkedAddress: null,
        kind: item.kind,
        zoneId: null,
        label: `${labelPrefix} R${item.row}·C${item.column}`,
        polygon: item.polygon,
        center: stats.center,
        width: stats.width,
        height: stats.height,
        depthLayers: item.kind === "diamond" ? 1 : Math.min(item.capacity, 3),
        holds: item.capacity,
        pile: item.kind === "diamond" && item.capacity > 1,
        observed: item.observed,
      };
    });
  }

  if (options.zones && options.zones.length > 0) {
    const out: OpeningGeometry[] = [];
    let rowCursor = 0;
    for (const zone of options.zones) {
      const zoneRows: Row[] = Array.from({ length: zone.rows }, () => ({
        columns: zone.columns,
        holds: zone.holds,
        pile: zone.pile,
        missing: [],
        height: 10,
      }));
      out.push(...buildRowsGeometry(zoneRows, zone.kind, zone.bounds, zone.zoneId, null, zone.depthLayers, rowCursor));
      rowCursor += zone.rows;
    }
    return out;
  }

  const kind = options.kindOverride ?? containerKindFromLook(look);
  return buildRowsGeometry(rows, kind, { left: 0, top: 0, right: 1, bottom: 1 }, null, rows, null, 0);
}

/** Standard ray-casting point-in-polygon check supporting diamonds, triangles, circles, and rects. */
export function pointInPolygon(point: Point2D, polygon: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x; const yi = polygon[i].y;
    const xj = polygon[j].x; const yj = polygon[j].y;
    const intersects = yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Picks the exact opening containing `point` inside the normalized wall [0, 1]^2 (returns null outside). */
export function pickOpeningInWall(openings: readonly OpeningGeometry[], point: Point2D): OpeningGeometry | null {
  if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
  for (const opening of openings) {
    if (pointInPolygon(point, opening.polygon)) return opening;
  }
  return null;
}

/** Non-overlapping tile placement for up to 12 zones across a single wide cellar photo. */
export function nextNonOverlappingZoneBounds(existingCount: number): { left: number; top: number; right: number; bottom: number } {
  const cols = existingCount < 4 ? 2 : existingCount < 9 ? 3 : 4;
  const rows = existingCount < 4 ? 2 : 3;
  const slot = existingCount % (cols * rows);
  const col = slot % cols;
  const row = Math.floor(slot / cols);
  return {
    left: col / cols,
    top: row / rows,
    right: (col + 1) / cols,
    bottom: (row + 1) / rows,
  };
}
