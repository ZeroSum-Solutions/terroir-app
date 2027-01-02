import { describe, expect, it } from "vitest";

import type { Corners, Row } from "@/domains/pilot/storage/port";
import { onPhoto, WHOLE } from "../photo-fit";
import { parseFitJson } from "./fit-import";
import { buildWallMesh, VERTEX_STRIDE } from "./gl-mesh";
import {
  applyHomography,
  homographyFromCorners,
  invertMat3,
  invertMat4,
  lookAtMat4,
  multiplyMat4,
  perspectiveMat4,
  projectCavityPointToFront,
  unprojectToWallPlane,
} from "./homography";
import { buildOpeningGeometries, pickOpeningInWall, pointInPolygon } from "./openings";
import { reconcilePhotoWithLedger, snapshotFromBottles } from "./scene-diff";
import { customPolygonSchema } from "./scene-types";

const OBLIQUE: Corners = [
  { x: 1200, y: 800 },
  { x: 8900, y: 1500 },
  { x: 9400, y: 9100 },
  { x: 600, y: 8400 },
];

describe("homography, camera-ray projection, and exact 3D picking", () => {
  it("matches photo-fit.ts onPhoto exactly across an oblique quadrilateral", () => {
    const H = homographyFromCorners(OBLIQUE);
    const HInv = invertMat3(H)!;
    const ref = onPhoto(OBLIQUE);

    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      for (const v of [0, 0.2, 0.5, 0.8, 1]) {
        const expected = ref(u, v);
        const actual = applyHomography(H, u, v);
        expect(actual.x * WHOLE).toBeCloseTo(expected.x, 4);
        expect(actual.y * WHOLE).toBeCloseTo(expected.y, 4);

        const back = applyHomography(HInv, actual.x, actual.y);
        expect(back.x).toBeCloseTo(u, 5);
        expect(back.y).toBeCloseTo(v, 5);
      }
    }
  });

  it("projects recessed cavity points accurately onto the front plane from eye E", () => {
    const eye = [0.5, 0.5, 2.0] as const;
    expect(projectCavityPointToFront(eye, [0.5, 0.5, -0.4])).toEqual({ x: 0.5, y: 0.5 });
    const off = projectCavityPointToFront(eye, [0.9, 0.5, -0.5]);
    expect(off.x).toBeCloseTo(0.5 + 0.4 * (2 / 2.5), 5);
    expect(off.y).toBeCloseTo(0.5, 5);
  });

  it("unprojects NDC rays onto the wall plane accurately and returns null outside the wall", () => {
    const proj = perspectiveMat4((42 * Math.PI) / 180, 1.5, 0.05, 30);
    const view = lookAtMat4([0, 0, 2.4], [0, 0, 0]);
    const vpInv = invertMat4(multiplyMat4(proj, view))!;
    expect(vpInv).not.toBeNull();

    // Center NDC (0, 0) hits wall origin (0, 0, 0) -> wall UV (0.5, 0.5).
    const hitCenter = unprojectToWallPlane(vpInv, 0, 0, 0)!;
    expect(hitCenter[0]).toBeCloseTo(0, 4);
    expect(hitCenter[1]).toBeCloseTo(0, 4);

    // Clicking far outside the wall returns null from pickOpeningInWall (no viewport fallback).
    const openings = buildOpeningGeometries([{ columns: 2, holds: 1, pile: false, missing: [], height: 10 }], "rack");
    expect(pickOpeningInWall(openings, { x: -0.25, y: 0.5 })).toBeNull();
    expect(pickOpeningInWall(openings, { x: 1.35, y: 0.5 })).toBeNull();
  });
});

describe("opening polygons for shelves, diamonds, cases, barrels, and multi-zone walls", () => {
  const rows: Row[] = [
    { columns: 4, holds: 2, pile: false, missing: [3], height: 10 },
    { columns: 4, holds: 12, pile: true, missing: [], height: 14 },
  ];

  it("skips missing openings, preserves row depth layers, and links canonical addresses", () => {
    const openings = buildOpeningGeometries(rows, "rack");
    expect(openings.map((o) => o.key)).toEqual(["1/1", "1/2", "1/4", "2/1", "2/2", "2/3", "2/4"]);
    expect(openings[0].depthLayers).toBe(2);
    expect(openings[0].linkedAddress).toEqual({ row: 1, column: 1 });
    expect(openings[3].pile).toBe(true);
    expect(pickOpeningInWall(openings, openings[1].center)?.key).toBe("1/2");
  });

  it("draws rhombic diamond polygons aligned with photo-fit centers and accurate hit-testing", () => {
    const diamondRows: Row[] = [
      { columns: 4, holds: 12, pile: true, missing: [], height: 10 },
      { columns: 4, holds: 12, pile: true, missing: [], height: 10 },
    ];
    const openings = buildOpeningGeometries(diamondRows, "diamond");
    const r1c1 = openings.find((o) => o.key === "1/1")!;
    const r2c1 = openings.find((o) => o.key === "2/1")!;
    expect(r1c1.center.x).toBeCloseTo(r2c1.center.x, 5);
    expect(pointInPolygon(r1c1.center, r1c1.polygon)).toBe(true);
    // Extreme corner of the cell bounding box lies outside the rhombus.
    expect(pointInPolygon({ x: 0.002, y: 0.002 }, r1c1.polygon)).toBe(false);
    expect(pickOpeningInWall(openings, r2c1.center)?.key).toBe("2/1");
  });

  it("builds 12-gon barrel heads and marks synthetic multi-zone openings as unlinked", () => {
    const barrelOpenings = buildOpeningGeometries([{ columns: 3, holds: 1, pile: false, missing: [], height: 10 }], "other", { kindOverride: "barrel" });
    expect(barrelOpenings).toHaveLength(3);
    expect(barrelOpenings[0].polygon).toHaveLength(12);
    expect(barrelOpenings[0].label).toContain("Barrel");

    const multi = buildOpeningGeometries(rows, "rack", {
      zones: [
        { zoneId: "z1", label: "Cases", kind: "case", bounds: { left: 0, top: 0, right: 0.5, bottom: 1 }, rows: 2, columns: 2, depthLayers: 1, pile: false, holds: 12 },
        { zoneId: "z2", label: "Barrels", kind: "barrel", bounds: { left: 0.5, top: 0, right: 1, bottom: 1 }, rows: 1, columns: 2, depthLayers: 1, pile: false, holds: 1 },
      ],
    });
    expect(multi.filter((o) => o.kind === "case")).toHaveLength(4);
    expect(multi.filter((o) => o.kind === "barrel")).toHaveLength(2);
    expect(multi.every((o) => o.linkedAddress === null)).toBe(true);
  });

  it("enforces 4-corner polygons on wooden cases while permitting triangular diamond bins", () => {
    const tri = [{ x: 0, y: 0 }, { x: 0.3, y: 0 }, { x: 0.15, y: 0.3 }];
    expect(customPolygonSchema.safeParse({ key: "1/1", row: 1, column: 1, kind: "case", capacity: 12, photoCenter: null, observed: true, polygon: tri }).success).toBe(false);
    expect(customPolygonSchema.safeParse({ key: "1/1", row: 1, column: 1, kind: "diamond", capacity: 3, photoCenter: null, observed: true, polygon: tri }).success).toBe(true);
  });
});

describe("fit.json importer (privacy & geometry)", () => {
  const sampleFit = JSON.stringify({
    version: 1,
    source: "/var/tmp/fictional-input/sample.jpg",
    rack: {
      type: "diamond_lattice_wall",
      params: { diamond_width: 0.3, diamond_height: 0.66 },
      ambiguous: ["peak_period_tie_3_vs_6"],
    },
    scale_source: "rack_height",
    camera: {
      single: {
        K: [[1500, 0, 750], [0, 1500, 1000], [0, 0, 1]],
        R: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
        t: [0, 1, 2],
        C: [0, -2, 1],
        image_size: [1500, 2000],
      },
    },
    bins: [
      { id: "A1", kind: "half-top", x: 0.15, z: 1.5, capacity: 5, px: [420, 560], visible: true },
      { id: "A2", kind: "diamond", x: 0.45, z: 1.5, capacity: 12, px: [740, 560], visible: true },
      { id: "B1", kind: "top-triangle", x: 0.3, z: 2.1, capacity: 3, px: null, visible: false },
    ],
  });

  it("strips source paths, flags mixed-capacity rows, tracks unobserved bins, and keeps imported bins unlinked", () => {
    const res = parseFitJson(sampleFit, { width: 1500, height: 2000 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(JSON.stringify(res.value)).not.toContain("fictional-input");
    expect(res.value.containerKind).toBe("diamond");
    expect(res.value.mixedCapacityRows).toEqual([1]);
    expect(res.value.unobservedCount).toBe(1);
    expect(res.value.polygons[2].polygon).toHaveLength(3);

    const openings = buildOpeningGeometries([], "diamond", { customPolygons: res.value.polygons });
    expect(openings.every((o) => o.linkedAddress === null)).toBe(true);
  });

  it("refuses a fit whose photo aspect ratio mismatches the loaded image", () => {
    const res = parseFitJson(sampleFit, { width: 2000, height: 1000 });
    expect(res.ok).toBe(false);
  });

  it("parses multi-shot cellar-from-photo fit.json with primary_shot, W/H params, object ambiguous notes, and shot-keyed px maps", () => {
    const multiShotFit = JSON.stringify({
      version: 1,
      primary_shot: "SHOT_A",
      rack: {
        type: "diamond_lattice_wall",
        params: { W: 0.301, H: 0.665 },
        ambiguous: [{ param: "peak_period", rule: "shorter period kept as a prior" }],
      },
      scale_source: "rack_height_m",
      camera: {
        SHOT_A: {
          K: [[1500, 0, 750], [0, 1500, 1000], [0, 0, 1]],
          R: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
          t: [0, 1, 2],
          C: [0, -2, 1],
          image_size: [1500, 2000],
        },
      },
      bins: [
        { id: "A1", kind: "half-top", x: 0.15, z: 1.5, capacity: 5, px: { SHOT_A: [420.5, 551.2] } },
        { id: "T1", kind: "top-triangle", x: 0.45, z: 2.1, capacity: 3, px: { SHOT_A: null } },
      ],
    });
    const res = parseFitJson(multiShotFit, { width: 1500, height: 2000 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.polygons).toHaveLength(2);
    expect(res.value.polygons[0].observed).toBe(true);
    expect(res.value.polygons[1].observed).toBe(false);
    expect(res.value.unobservedCount).toBe(1);
    expect(res.value.ambiguousNotes[0]).toContain("peak_period");
  });
});

describe("ledger diffing (no ghost bottles, depth & swaps) and 3D mesh generation", () => {
  const openings = buildOpeningGeometries([{ columns: 4, holds: 2, pile: false, missing: [], height: 10 }], "rack");

  it("detects matched, removed, slot move, depth move, partial removal, replaced, and added bottles", () => {
    const snapshot = snapshotFromBottles(openings, [
      { key: "1/1", bottleId: "b1", place: 1 },
      { key: "1/2", bottleId: "b2", place: 1 },
      { key: "1/2", bottleId: "b3", place: 2 },
      { key: "1/3", bottleId: "b4", place: 1 },
    ]);
    const diffs = reconcilePhotoWithLedger(
      openings,
      [
        { key: "1/2", bottleId: "b2", place: 1 }, // partial removal (b3 gone)
        { key: "1/3", bottleId: "b5", place: 1 }, // replaced with different bottle
        { key: "1/4", bottleId: "b1", place: 1 }, // moved from 1/1
      ],
      snapshot,
    );
    expect(diffs.get("1/1")?.status).toBe("removed");
    expect(diffs.get("1/2")?.status).toBe("partial");
    expect(diffs.get("1/3")?.status).toBe("replaced");
    expect(diffs.get("1/4")?.status).toBe("moved");
    expect(diffs.get("1/4")?.movedFromKey).toBe("1/1");

    // Depth change (front -> back) inside same ordered opening counts as moved, not matched.
    const depthDiffs = reconcilePhotoWithLedger(openings, [{ key: "1/1", bottleId: "b1", place: 2 }], snapshot);
    expect(depthDiffs.get("1/1")?.status).toBe("moved");
    expect(depthDiffs.get("1/1")?.occupiedPlaces).toEqual([2]);
  });

  it("emits zero photographed bottle cutout faces on confirmed removed or empty slots", () => {
    const snapshot = snapshotFromBottles(openings, [{ key: "1/1", bottleId: "b1", place: 1 }]);
    const diffs = reconcilePhotoWithLedger(openings, [], snapshot);
    const mesh = buildWallMesh({
      wallAspect: 1.4,
      recessDepth: 0.18,
      openings,
      diffs,
      hasConfirmedSnapshot: true,
      emptyPatchCenter: { x: 0.6, y: 0.5 },
      selectedKey: null,
      litKey: null,
      pullProgress: 0,
      cases: {},
    });
    expect(mesh.opaqueIndexCount).toBeGreaterThan(0);
    expect(mesh.frameIndexCount).toBe(6);

    let photoBottleVertices = 0;
    for (let i = 0; i < mesh.vertices.length; i += VERTEX_STRIDE) {
      const layer = mesh.vertices[i + 10];
      const stateTone = mesh.vertices[i + 13];
      if (layer === 2 && stateTone === 0) photoBottleVertices += 1;
    }
    expect(photoBottleVertices).toBe(0);
  });

  it("safely builds case geometry even if handed a non-4-vertex polygon", () => {
    const triCase = [{
      ...openings[0],
      kind: "case" as const,
      polygon: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.1 }, { x: 0.25, y: 0.4 }],
    }];
    const mesh = buildWallMesh({
      wallAspect: 1.2,
      recessDepth: 0.18,
      openings: triCase,
      diffs: new Map(),
      hasConfirmedSnapshot: false,
      emptyPatchCenter: null,
      selectedKey: null,
      litKey: null,
      pullProgress: 0,
      cases: { "1/1": { sealed: false, format: "6x750ml", lidOpen: true, labelText: "OWC" } },
    });
    expect([...mesh.vertices].every((n) => Number.isFinite(n))).toBe(true);
  });
});
