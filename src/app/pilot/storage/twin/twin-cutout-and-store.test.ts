import { describe, expect, it } from "vitest";

import { requestPilotVisibilityCheck, SIGNED_OUT_EVENT } from "@/lib/pilot/navigation-events";
import { START } from "../photo-fit";
import { buildCutoutAnalysis, detectStructureFromRectified, rectifyPhotoBuffer, type RgbaBuffer } from "./cutout-analyzer";
import { buildOpeningGeometries } from "./openings";
import {
  clearAccountScenes,
  clearAllTwinScenes,
  exportSanitizedScene,
  forgetTwinScene,
  importSanitizedScene,
  loadTwinScene,
  saveTwinScene,
} from "./scene-store";
import { createEmptyScene } from "./scene-types";

/** Creates a synthetic crisp photographic shelf wall: bright wood dividers around dark cavities. */
function makeSyntheticShelfBuffer(width: number, height: number, rows: number, cols: number): RgbaBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  const cellW = width / cols;
  const cellH = height / rows;
  for (let y = 0; y < height; y += 1) {
    const ry = y % cellH;
    const isHorizBoard = ry < 4 || ry > cellH - 4;
    for (let x = 0; x < width; x += 1) {
      const rx = x % cellW;
      const isVertBoard = rx < 4 || rx > cellW - 4;
      const idx = (y * width + x) * 4;
      if (isHorizBoard || isVertBoard) {
        data[idx] = 195; data[idx + 1] = 158; data[idx + 2] = 115; data[idx + 3] = 255;
      } else {
        data[idx] = 28; data[idx + 1] = 22; data[idx + 2] = 24; data[idx + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

/** Creates horizontal shelf bands with zero vertical dividers (1-axis periodicity only). */
function makeHorizontalOnlyStripes(width: number, height: number, rows: number): RgbaBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  const cellH = height / rows;
  for (let y = 0; y < height; y += 1) {
    const isBoard = (y % cellH) < 4;
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const v = isBoard ? 210 : 30;
      data[idx] = v; data[idx + 1] = v; data[idx + 2] = v; data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

describe("cutout-analyzer: rectification, alpha frame cutout, and auto structure", () => {
  it("rectifies a photo buffer with pixel-center accuracy and leaves out-of-frame pixels transparent", () => {
    // 2x2 checkerboard under identity corners must preserve exact 0 and 255 values without half-pixel blur.
    const checker: RgbaBuffer = {
      width: 2,
      height: 2,
      data: new Uint8ClampedArray([
        0, 0, 0, 255, 255, 255, 255, 255,
        255, 255, 255, 255, 0, 0, 0, 255,
      ]),
    };
    const identityCorners = [
      { x: 0, y: 0 },
      { x: 10_000, y: 0 },
      { x: 10_000, y: 10_000 },
      { x: 0, y: 10_000 },
    ] as typeof START;
    const exact = rectifyPhotoBuffer(checker, identityCorners, 2, 2);
    expect([exact.data[0], exact.data[4], exact.data[8], exact.data[12]]).toEqual([0, 255, 255, 0]);

    const src = makeSyntheticShelfBuffer(120, 90, 3, 4);
    const outOfBoundsCorners = [
      { x: -1000, y: 0 },
      { x: 10000, y: 0 },
      { x: 10000, y: 10000 },
      { x: -1000, y: 10000 },
    ] as const;
    const rect = rectifyPhotoBuffer(src, [...outOfBoundsCorners] as typeof START, 60, 45);
    expect(rect.data[3]).toBe(0);
    const mid = (22 * 60 + 30) * 4;
    expect(rect.data[mid + 3]).toBe(255);
  });

  it("cuts openings transparent and only picks emptyPatchCenter from confirmed-empty openings", () => {
    const rect = makeSyntheticShelfBuffer(120, 90, 3, 4);
    const openings = buildOpeningGeometries(
      Array.from({ length: 3 }, () => ({ columns: 4, holds: 1, pile: false, missing: [], height: 10 })),
      "rack",
    );

    // Without confirmed-empty keys, never guess an occupied dark bottle as an empty cavity patch.
    const unconfirmed = buildCutoutAnalysis(rect, openings, 0.5, 0);
    expect(unconfirmed.frameAlpha[1 * 120 + 1]).toBe(255);
    const cx = Math.round(openings[0].center.x * 120);
    const cy = Math.round(openings[0].center.y * 90);
    expect(unconfirmed.frameAlpha[cy * 120 + cx]).toBe(0);
    expect(unconfirmed.emptyPatchCenter).toBeNull();

    // When "2/3" is explicitly confirmed empty, emptyPatchCenter selects that opening.
    const confirmed = buildCutoutAnalysis(rect, openings, 0.5, 0, new Set(["2/3"]));
    const target = openings.find((o) => o.key === "2/3")!;
    expect(confirmed.emptyPatchCenter).toEqual(target.center);
  });

  it("detects repeating 2-axis shelf structure and abstains on flat walls or 1-axis-only stripes", () => {
    const grid = makeSyntheticShelfBuffer(160, 120, 4, 5);
    const detected = detectStructureFromRectified(grid);
    expect(detected.abstained).toBe(false);
    expect(detected.rows).toBe(4);
    expect(detected.columns).toBe(5);
    expect(detected.suggestedKind).toBe("rack");

    const flat: RgbaBuffer = { width: 120, height: 90, data: new Uint8ClampedArray(120 * 90 * 4).fill(120) };
    expect(detectStructureFromRectified(flat).abstained).toBe(true);

    const horizOnly = makeHorizontalOnlyStripes(160, 120, 4);
    expect(detectStructureFromRectified(horizOnly).abstained).toBe(true);
  });
});

describe("scene-store: scoped persistence, session cleanup, and sanitized export", () => {
  const bindingA = { accountId: "acct-a", tenantId: "ten-a", unitId: "unit-1", mediaId: "media-1" };
  const bindingB = { accountId: "acct-b", tenantId: "ten-b", unitId: "unit-1", mediaId: "media-1" };

  it("isolates scenes per account, keeps them across visibility rechecks, and purges on sign-out", async () => {
    await clearAllTwinScenes();
    const scene = createEmptyScene(START, "diamond");
    scene.barrels["1/1"] = {
      lotName: "Private Cask",
      vintage: "2023",
      cooperage: "French oak",
      capacityLiters: 228,
      fillPercent: 95,
      notes: "Owner secret note",
    };

    const saved = await saveTwinScene(bindingA, scene);
    expect(saved.ok).toBe(true);
    expect((await loadTwinScene(bindingA))?.barrels["1/1"].lotName).toBe("Private Cask");
    expect(await loadTwinScene(bindingB)).toBeNull();

    // Tab visibility recheck must NOT wipe the user's saved scene.
    requestPilotVisibilityCheck();
    await Promise.resolve();
    expect((await loadTwinScene(bindingA))?.barrels["1/1"].lotName).toBe("Private Cask");

    // Real sign-out event MUST purge scenes even when no 3D component is mounted.
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    await Promise.resolve();
    expect(await loadTwinScene(bindingA)).toBeNull();

    // Explicit per-account clearing also isolates accounts cleanly.
    await saveTwinScene(bindingA, scene);
    await saveTwinScene(bindingB, scene);
    await clearAccountScenes("acct-a");
    expect(await loadTwinScene(bindingA)).toBeNull();
    expect(await loadTwinScene(bindingB)).not.toBeNull();
    await forgetTwinScene(bindingB);
  });

  it("strips private notes, bottle IDs, unit IDs, and wall/zone names while round-tripping studioRows", () => {
    const scene = createEmptyScene(START, "case");
    scene.cornersFromImport = true;
    scene.photoSnapshot = [{ key: "1/1", bottles: [{ bottleId: "secret-bottle-uuid", place: 1 }] }];
    scene.barrels["1/1"] = { lotName: "Private", vintage: "2021", cooperage: "Oak", capacityLiters: 228, fillPercent: 100, notes: "Private" };
    scene.zones = [{
      zoneId: "z1",
      label: "Basement Vault Secret",
      kind: "case",
      bounds: { left: 0, top: 0, right: 0.5, bottom: 1 },
      rows: 2,
      columns: 2,
      depthLayers: 1,
      pile: false,
      holds: 12,
    }];
    scene.walls = [{ wallId: "w1", name: "Master Suite Cellar", placement: "straight", widthRatio: 1, heightRatio: 1, unitId: "unit-secret" }];

    const studioRows = [{ columns: 5, holds: 2, pile: false, missing: [], height: 10 }];
    const exported = exportSanitizedScene(scene, studioRows);
    const json = JSON.stringify(exported);
    expect(json).not.toContain("secret-bottle-uuid");
    expect(json).not.toContain("unit-secret");
    expect(json).not.toContain("Private");
    expect(json).not.toContain("Basement Vault Secret");
    expect(json).not.toContain("Master Suite Cellar");

    const reimported = importSanitizedScene(json, createEmptyScene(START, "rack"));
    expect(reimported.ok).toBe(true);
    if (reimported.ok) {
      expect(reimported.scene.cornersFromImport).toBe(true);
      expect(reimported.scene.walls).toHaveLength(1);
      expect(reimported.scene.walls[0].name).toBe("Wall 1");
      expect(reimported.scene.walls[0].unitId).toBeNull();
      expect(reimported.scene.zones[0].label).toBe("Zone 1");
      expect(reimported.studioRows).toEqual(studioRows);
    }
  });
});
