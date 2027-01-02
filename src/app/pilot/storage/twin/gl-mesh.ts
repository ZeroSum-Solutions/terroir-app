import type { OpeningLedgerDiff } from "./scene-diff";
import type { CaseMeta, OpeningGeometry, Point2D } from "./scene-types";

/**
 * Indexed WebGL2 mesh generator for the Real-Photo 3D Cellar Cutout Twin.
 *
 * Vertex layout (14 floats / vertex, 56-byte stride):
 *   pos (3), wallUv (2), sourceUv (2), normal (3), flags (4: [layer, ao, accent, stateTone])
 *
 * Truth guarantees:
 *  - When a photo snapshot is confirmed and an opening has 0 live bottles (`removed` or empty),
 *    NO bottle face is generated and an opaque cavity patch covers the backplane (zero ghost bottles).
 *  - Ordered multi-depth slots (`place` 1..3) place bottles at their exact depth layer.
 *  - Replaced or newly added bottles render an honest live marker (`stateTone = 1`) rather than
 *    tinting a prior bottle's photographed pixels.
 *  - Open OWC wooden cases render a recessed interior tray rather than duplicating the lid exterior.
 */

export const VERTEX_STRIDE = 14;

export type TwinMeshData = {
  vertices: Float32Array;
  indices: Uint32Array;
  opaqueIndexCount: number;
  frameIndexOffset: number;
  frameIndexCount: number;
};

export type MeshBuildInput = {
  wallAspect: number;
  recessDepth: number;
  openings: readonly OpeningGeometry[];
  diffs: ReadonlyMap<string, OpeningLedgerDiff>;
  hasConfirmedSnapshot: boolean;
  emptyPatchCenter: Point2D | null;
  selectedKey: string | null;
  litKey: string | null;
  pullProgress: number;
  cases: Readonly<Record<string, CaseMeta>>;
};

class MeshBuilder {
  readonly verts: number[] = [];
  readonly idx: number[] = [];

  pushVertex(
    px: number, py: number, pz: number,
    wu: number, wv: number,
    su: number, sv: number,
    nx: number, ny: number, nz: number,
    layer: number, ao: number, accent: number, stateTone: number,
  ): number {
    const id = this.verts.length / VERTEX_STRIDE;
    this.verts.push(px, py, pz, wu, wv, su, sv, nx, ny, nz, layer, ao, accent, stateTone);
    return id;
  }

  addQuad(a: number, b: number, c: number, d: number) {
    this.idx.push(a, b, c, a, c, d);
  }
}

export function buildWallMesh(input: MeshBuildInput): TwinMeshData {
  const { wallAspect, recessDepth, openings, diffs, hasConfirmedSnapshot, emptyPatchCenter, selectedKey, litKey, pullProgress, cases } = input;
  const mb = new MeshBuilder();
  const depth = Math.max(recessDepth, 0.04);
  const toX = (u: number) => (u - 0.5) * wallAspect;
  const toY = (v: number) => 0.5 - v;
  const openingByKey = new Map(openings.map((o) => [o.key, o]));

  // 1. Back cavity plane (Layer 1, z = -depth).
  {
    const z = -depth;
    const v0 = mb.pushVertex(toX(0), toY(0), z, 0, 0, 0, 0, 0, 0, 1, 1, 0.54, 0, 0);
    const v1 = mb.pushVertex(toX(1), toY(0), z, 1, 0, 1, 0, 0, 0, 1, 1, 0.54, 0, 0);
    const v2 = mb.pushVertex(toX(1), toY(1), z, 1, 1, 1, 1, 0, 0, 1, 1, 0.54, 0, 0);
    const v3 = mb.pushVertex(toX(0), toY(1), z, 0, 1, 0, 1, 0, 0, 1, 1, 0.54, 0, 0);
    mb.addQuad(v0, v1, v2, v3);
  }

  // 2. Per-opening interior cavity walls + bottles / cases / barrels.
  for (const opening of openings) {
    const poly = opening.polygon;
    if (poly.length < 3) continue;

    const diff = diffs.get(opening.key);
    const status = diff?.status ?? "unconfirmed";
    const liveCount = diff?.liveCount ?? 0;
    const isSelected = opening.key === selectedKey;
    const isLit = opening.key === litKey;
    const accent = isLit ? 1 : isSelected ? 0.55 : 0;

    // 2a. Extruded interior cavity side walls.
    const wallDepth = opening.kind === "barrel" ? depth * 0.85 : depth;
    const cavityPatched = status === "removed" || status === "replaced" || status === "added";
    for (let i = 0; i < poly.length; i += 1) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % poly.length];
      const ex = toX(p1.x) - toX(p0.x);
      const ey = toY(p1.y) - toY(p0.y);
      const len = Math.hypot(ex, ey) || 1;
      const nx = ey / len;
      const ny = -ex / len;
      const sideLayer = cavityPatched ? 2 : 1;
      const sideTone = cavityPatched ? -2 : 0;
      const a = mb.pushVertex(toX(p0.x), toY(p0.y), -0.002, p0.x, p0.y, p0.x, p0.y, nx, ny, 0.25, sideLayer, 0.82, 0, sideTone);
      const b = mb.pushVertex(toX(p1.x), toY(p1.y), -0.002, p1.x, p1.y, p1.x, p1.y, nx, ny, 0.25, sideLayer, 0.82, 0, sideTone);
      const c = mb.pushVertex(toX(p1.x), toY(p1.y), -wallDepth, p1.x, p1.y, p1.x, p1.y, nx, ny, 0.15, sideLayer, 0.44, 0, sideTone);
      const d = mb.pushVertex(toX(p0.x), toY(p0.y), -wallDepth, p0.x, p0.y, p0.x, p0.y, nx, ny, 0.15, sideLayer, 0.44, 0, sideTone);
      mb.addQuad(a, b, c, d);
    }

    // 2b. When a photographed bottle was removed or replaced, cover the backplane so no ghost pixels peek behind.
    if (status === "removed" || status === "replaced" || status === "added") {
      const patchTone = emptyPatchCenter ? -1 : -2;
      const patchMap = (p: Point2D): Point2D => emptyPatchCenter
        ? {
            x: Math.min(Math.max(emptyPatchCenter.x + (p.x - opening.center.x) * 0.75, 0.002), 0.998),
            y: Math.min(Math.max(emptyPatchCenter.y + (p.y - opening.center.y) * 0.75, 0.002), 0.998),
          }
        : p;
      addPolygonCutout(mb, opening, toX, toY, patchMap, -depth + 0.003, 1.0, 0.65, 0, patchTone);
    }

    // Resolve source UV mapping for live objects.
    const movedSrc = diff?.movedFromKey ? openingByKey.get(diff.movedFromKey) : undefined;
    const srcCenter = movedSrc ? movedSrc.center : opening.center;
    const srcScaleX = movedSrc ? movedSrc.width / Math.max(opening.width, 0.005) : 1;
    const srcScaleY = movedSrc ? movedSrc.height / Math.max(opening.height, 0.005) : 1;
    const mapSrc = (p: Point2D): Point2D => ({
      x: Math.min(Math.max(srcCenter.x + (p.x - opening.center.x) * srcScaleX, 0.002), 0.998),
      y: Math.min(Math.max(srcCenter.y + (p.y - opening.center.y) * srcScaleY, 0.002), 0.998),
    });

    const pull = isSelected ? pullProgress * depth * 1.15 : isLit ? depth * 0.22 : 0;

    if (opening.kind === "case") {
      const lidOpen = Boolean(cases[opening.key]?.lidOpen);
      addCaseGeometry(mb, opening, toX, toY, mapSrc, depth, pull, lidOpen, accent);
    } else if (opening.kind === "barrel") {
      addBarrelGeometry(mb, opening, toX, toY, mapSrc, depth, pull, accent);
    } else if (status === "removed" || (hasConfirmedSnapshot && liveCount === 0)) {
      // Confirmed empty or removed slot: render NO bottle face (zero ghost bottle!).
    } else {
      const isNonPhotoBottle = status === "added" || status === "replaced";
      const objectTone = isNonPhotoBottle ? 1 : 0;
      const orderedPlaces = !opening.pile && opening.depthLayers > 1 && diff && diff.occupiedPlaces.length > 0
        ? diff.occupiedPlaces
        : [1];

      // Draw deepest layer first so front layers properly sit ahead.
      const descending = [...orderedPlaces].sort((a, b) => b - a);
      const maxSlots = Math.max(opening.depthLayers, 1);
      for (const place of descending) {
        const layerIdx = maxSlots === 2 && place === 2 ? 2 : Math.min(Math.max(place - 1, 0), 2);
        const isFrontMost = place === descending[descending.length - 1];
        const zFace = -(0.16 + layerIdx * 0.3) * depth + (isFrontMost ? pull : 0);
        const ao = isFrontMost ? (isSelected ? 1.08 : 0.96) : 0.72 - layerIdx * 0.12;
        const shrink = isFrontMost ? 0.92 : 0.84 - layerIdx * 0.03;
        addPolygonCutout(mb, opening, toX, toY, mapSrc, zFace, shrink, ao, isFrontMost ? accent : 0, objectTone);
        if (isFrontMost && pull > 0.006) {
          addPullSides(mb, opening, toX, toY, mapSrc, zFace, -depth * 0.36, shrink, accent, objectTone);
        }
      }
    }

    if (isLit || isSelected) {
      addPolygonRim(mb, opening, toX, toY, 0.004, isLit ? 1 : 0.15, isLit ? 0.96 : 0.78);
    }
  }

  const opaqueIndexCount = mb.idx.length;
  const frameIndexOffset = mb.idx.length;
  {
    const v0 = mb.pushVertex(toX(0), toY(0), 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0);
    const v1 = mb.pushVertex(toX(1), toY(0), 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0);
    const v2 = mb.pushVertex(toX(1), toY(1), 0, 1, 1, 1, 1, 0, 0, 1, 0, 1, 0, 0);
    const v3 = mb.pushVertex(toX(0), toY(1), 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 0);
    mb.addQuad(v0, v1, v2, v3);
  }

  return {
    vertices: new Float32Array(mb.verts),
    indices: new Uint32Array(mb.idx),
    opaqueIndexCount,
    frameIndexOffset,
    frameIndexCount: mb.idx.length - frameIndexOffset,
  };
}

function addPolygonCutout(
  mb: MeshBuilder, opening: OpeningGeometry, toX: (u: number) => number, toY: (v: number) => number,
  mapSrc: (p: Point2D) => Point2D, z: number, shrink: number, ao: number, accent: number, stateTone: number,
) {
  const c = opening.center;
  const sc = mapSrc(c);
  const centerIdx = mb.pushVertex(toX(c.x), toY(c.y), z, c.x, c.y, sc.x, sc.y, 0, 0, 1, 2, ao, accent, stateTone);
  const rimIndices: number[] = [];
  for (const p of opening.polygon) {
    const px = c.x + (p.x - c.x) * shrink;
    const py = c.y + (p.y - c.y) * shrink;
    const sp = mapSrc({ x: px, y: py });
    rimIndices.push(mb.pushVertex(toX(px), toY(py), z, px, py, sp.x, sp.y, 0, 0, 1, 2, ao * 0.94, accent, stateTone));
  }
  for (let i = 0; i < rimIndices.length; i += 1) {
    mb.idx.push(centerIdx, rimIndices[i], rimIndices[(i + 1) % rimIndices.length]);
  }
}

function addPullSides(
  mb: MeshBuilder, opening: OpeningGeometry, toX: (u: number) => number, toY: (v: number) => number,
  mapSrc: (p: Point2D) => Point2D, zFront: number, zBack: number, shrink: number, accent: number, stateTone: number,
) {
  const c = opening.center;
  const pts = opening.polygon.map((p) => ({ x: c.x + (p.x - c.x) * shrink, y: c.y + (p.y - c.y) * shrink }));
  for (let i = 0; i < pts.length; i += 1) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    const s0 = mapSrc(p0);
    const s1 = mapSrc(p1);
    const ex = toX(p1.x) - toX(p0.x);
    const ey = toY(p1.y) - toY(p0.y);
    const len = Math.hypot(ex, ey) || 1;
    const nx = -ey / len;
    const ny = ex / len;
    const a = mb.pushVertex(toX(p0.x), toY(p0.y), zFront, p0.x, p0.y, s0.x, s0.y, nx, ny, 0.2, 2, 0.78, accent * 0.4, stateTone);
    const b = mb.pushVertex(toX(p1.x), toY(p1.y), zFront, p1.x, p1.y, s1.x, s1.y, nx, ny, 0.2, 2, 0.78, accent * 0.4, stateTone);
    const d = mb.pushVertex(toX(p1.x), toY(p1.y), zBack, p1.x, p1.y, s1.x, s1.y, nx, ny, 0.1, 2, 0.48, 0, stateTone);
    const e = mb.pushVertex(toX(p0.x), toY(p0.y), zBack, p0.x, p0.y, s0.x, s0.y, nx, ny, 0.1, 2, 0.48, 0, stateTone);
    mb.addQuad(a, b, d, e);
  }
}

/** OWC Wooden Case with defensive 4-corner quad extraction and honest recessed dark interior when opened. */
function addCaseGeometry(
  mb: MeshBuilder, opening: OpeningGeometry, toX: (u: number) => number, toY: (v: number) => number,
  mapSrc: (p: Point2D) => Point2D, depth: number, pull: number, lidOpen: boolean, accent: number,
) {
  // Honest recessed dark interior tray (never duplicates exterior lid photography).
  addPolygonCutout(mb, opening, toX, toY, mapSrc, -depth * 0.58 + pull * 0.35, 0.9, 0.78, accent * 0.25, -2);

  let tl: Point2D; let tr: Point2D; let br: Point2D; let bl: Point2D;
  if (opening.polygon.length === 4) {
    [tl, tr, br, bl] = opening.polygon;
  } else {
    const xs = opening.polygon.map((p) => p.x);
    const ys = opening.polygon.map((p) => p.y);
    const l = Math.min(...xs); const r = Math.max(...xs); const t = Math.min(...ys); const b = Math.max(...ys);
    tl = { x: l, y: t }; tr = { x: r, y: t }; br = { x: r, y: b }; bl = { x: l, y: b };
  }

  const hingeZ = -depth * 0.08 + pull;
  const openRad = lidOpen ? (68 * Math.PI) / 180 : 0;
  const hWorld = Math.abs(toY(tl.y) - toY(bl.y));
  const botY = toY(tl.y) - hWorld * Math.cos(openRad);
  const botZ = hingeZ + hWorld * Math.sin(openRad);
  const ny = Math.sin(openRad);
  const nz = Math.cos(openRad);

  const stl = mapSrc(tl); const str = mapSrc(tr); const sbr = mapSrc(br); const sbl = mapSrc(bl);
  const v0 = mb.pushVertex(toX(tl.x), toY(tl.y), hingeZ, tl.x, tl.y, stl.x, stl.y, 0, ny, nz, 2, 1.0, accent, 0);
  const v1 = mb.pushVertex(toX(tr.x), toY(tr.y), hingeZ, tr.x, tr.y, str.x, str.y, 0, ny, nz, 2, 1.0, accent, 0);
  const v2 = mb.pushVertex(toX(br.x), botY, botZ, br.x, br.y, sbr.x, sbr.y, 0, ny, nz, 2, 0.94, accent, 0);
  const v3 = mb.pushVertex(toX(bl.x), botY, botZ, bl.x, bl.y, sbl.x, sbl.y, 0, ny, nz, 2, 0.94, accent, 0);
  mb.addQuad(v0, v1, v2, v3);
}

function addBarrelGeometry(
  mb: MeshBuilder, opening: OpeningGeometry, toX: (u: number) => number, toY: (v: number) => number,
  mapSrc: (p: Point2D) => Point2D, depth: number, pull: number, accent: number,
) {
  const zHead = -depth * 0.1 + pull;
  addPolygonCutout(mb, opening, toX, toY, mapSrc, zHead, 0.94, 1.02, accent, 0);
  addPullSides(mb, opening, toX, toY, mapSrc, zHead + depth * 0.04, -depth * 0.72, 0.96, accent * 0.5, 0);
}

function addPolygonRim(
  mb: MeshBuilder, opening: OpeningGeometry, toX: (u: number) => number, toY: (v: number) => number,
  z: number, accent: number, alpha: number,
) {
  const c = opening.center;
  const poly = opening.polygon;
  for (let i = 0; i < poly.length; i += 1) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    const i0 = { x: c.x + (p0.x - c.x) * 0.88, y: c.y + (p0.y - c.y) * 0.88 };
    const i1 = { x: c.x + (p1.x - c.x) * 0.88, y: c.y + (p1.y - c.y) * 0.88 };
    const a = mb.pushVertex(toX(p0.x), toY(p0.y), z, 0, 0, 0, 0, 0, 0, 1, 3, alpha, accent, 0);
    const b = mb.pushVertex(toX(p1.x), toY(p1.y), z, 0, 0, 0, 0, 0, 0, 1, 3, alpha, accent, 0);
    const d = mb.pushVertex(toX(i1.x), toY(i1.y), z, 0, 0, 0, 0, 0, 0, 1, 3, alpha, accent, 0);
    const e = mb.pushVertex(toX(i0.x), toY(i0.y), z, 0, 0, 0, 0, 0, 0, 1, 3, alpha, accent, 0);
    mb.addQuad(a, b, d, e);
  }
}
