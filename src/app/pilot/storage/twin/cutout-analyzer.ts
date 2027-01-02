import type { Corners } from "@/domains/pilot/storage/port";
import { applyHomography, homographyFromCorners } from "./homography";
import { pointInPolygon } from "./openings";
import type { ContainerKind, OpeningGeometry, Point2D } from "./scene-types";

/**
 * Pure TypeScript real-photo cutout & classical structure analyzer.
 *
 * Operates strictly on raw RGBA pixel buffers (zero WASM, zero `blob:`/`data:` image URLs,
 * zero paid vision calls).
 */

export type RgbaBuffer = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

export type SlotPixelSample = {
  key: string;
  meanLuma: number;
  contrast: number;
  rgb: readonly [number, number, number];
};

export type CutoutAnalysis = {
  maskWidth: number;
  maskHeight: number;
  /** Single-channel alpha bytes (255 = opaque front frame, 0 = cut-out opening cavity). */
  frameAlpha: Uint8Array;
  slotSamples: Map<string, SlotPixelSample>;
  /** Center of an explicitly confirmed-empty opening (null if none confirmed empty). */
  emptyPatchCenter: Point2D | null;
};

export type StructureProposal = {
  abstained: boolean;
  rows: number;
  columns: number;
  suggestedKind: ContainerKind;
  confidence: number;
  reason: string;
};

/**
 * Bilinearly warps `corners` from `source` into an upright buffer using exact pixel-center
 * sampling (`u * width - 0.5`) so identity warps preserve crisp edges without blur.
 */
export function rectifyPhotoBuffer(
  source: RgbaBuffer,
  corners: Corners,
  outWidth: number,
  outHeight: number,
): RgbaBuffer {
  const H = homographyFromCorners(corners);
  const data = new Uint8ClampedArray(outWidth * outHeight * 4);
  const sw = source.width;
  const sh = source.height;
  const src = source.data;

  for (let y = 0; y < outHeight; y += 1) {
    const v = (y + 0.5) / outHeight;
    for (let x = 0; x < outWidth; x += 1) {
      const u = (x + 0.5) / outWidth;
      const p = applyHomography(H, u, v);
      const dstIdx = (y * outWidth + x) * 4;
      // Leave uncaptured out-of-frame pixels transparent (never stretch edges).
      if (p.x < 0 || p.y < 0 || p.x > 1 || p.y > 1) {
        data[dstIdx + 3] = 0;
        continue;
      }
      const sx = Math.min(Math.max(p.x * sw - 0.5, 0), sw - 1);
      const sy = Math.min(Math.max(p.y * sh - 0.5, 0), sh - 1);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(x0 + 1, sw - 1);
      const y1 = Math.min(y0 + 1, sh - 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      data[dstIdx] = Math.round(src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11);
      data[dstIdx + 1] = Math.round(src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11);
      data[dstIdx + 2] = Math.round(src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11);
      data[dstIdx + 3] = 255;
    }
  }
  return { width: outWidth, height: outHeight, data };
}

function lumaAt(buf: RgbaBuffer, x: number, y: number): number {
  const idx = (y * buf.width + x) * 4;
  return 0.299 * buf.data[idx] + 0.587 * buf.data[idx + 1] + 0.114 * buf.data[idx + 2];
}

/**
 * Generates the front-frame alpha cutout mask and samples pixel tones per opening.
 * `emptyPatchCenter` is ONLY selected from `confirmedEmptyKeys` (openings confirmed empty
 * when photographed) so a dark bottle is never borrowed as an "empty" cavity patch.
 */
export function buildCutoutAnalysis(
  rectified: RgbaBuffer,
  openings: readonly OpeningGeometry[],
  sensitivity: number,
  featherPx: number,
  confirmedEmptyKeys: ReadonlySet<string> = new Set(),
): CutoutAnalysis {
  const { width, height, data } = rectified;
  const rawMask = new Uint8Array(width * height);
  rawMask.fill(255);
  const slotSamples = new Map<string, SlotPixelSample>();

  let borderSum = 0; let borderCount = 0;
  for (let x = 0; x < width; x += 4) {
    for (const y of [2, height - 3]) {
      if (y >= 0 && y < height && data[(y * width + x) * 4 + 3] > 0) {
        borderSum += lumaAt(rectified, x, y);
        borderCount += 1;
      }
    }
  }
  const frameLuma = borderCount > 0 ? borderSum / borderCount : 135;

  for (const opening of openings) {
    const xs = opening.polygon.map((p) => p.x);
    const ys = opening.polygon.map((p) => p.y);
    const x0 = Math.max(0, Math.floor(Math.min(...xs) * width));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(...xs) * width));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) * height));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(...ys) * height));

    let rSum = 0; let gSum = 0; let bSum = 0; let lSum = 0; let lSq = 0; let n = 0;
    for (let y = y0; y <= y1; y += 1) {
      const v = (y + 0.5) / height;
      for (let x = x0; x <= x1; x += 1) {
        const u = (x + 0.5) / width;
        if (!pointInPolygon({ x: u, y: v }, opening.polygon)) continue;
        const idx = (y * width + x) * 4;
        if (data[idx + 3] === 0) continue;
        const r = data[idx]; const g = data[idx + 1]; const b = data[idx + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        rSum += r; gSum += g; bSum += b; lSum += luma; lSq += luma * luma; n += 1;

        const dx = Math.abs(u - opening.center.x) / Math.max(opening.width * 0.5, 0.01);
        const dy = Math.abs(v - opening.center.y) / Math.max(opening.height * 0.5, 0.01);
        const nearEdge = Math.max(dx, dy) > 0.72;
        const looksLikeFrame = nearEdge && Math.abs(luma - frameLuma) < 28 * sensitivity && luma > frameLuma - 18;
        rawMask[y * width + x] = looksLikeFrame ? 255 : 0;
      }
    }

    if (n > 0) {
      const meanLuma = lSum / n;
      const variance = Math.max(0, lSq / n - meanLuma * meanLuma);
      slotSamples.set(opening.key, {
        key: opening.key,
        meanLuma,
        contrast: Math.sqrt(variance),
        rgb: [Math.round(rSum / n), Math.round(gSum / n), Math.round(bSum / n)],
      });
    }
  }

  const radius = Math.min(Math.max(Math.round(featherPx), 0), 4);
  const frameAlpha = radius === 0 ? rawMask : boxFeather(rawMask, width, height, radius);

  // ONLY borrow empty cavity pixels from openings explicitly confirmed empty in the snapshot.
  let emptyPatchCenter: Point2D | null = null;
  let bestEmptyScore = Infinity;
  for (const opening of openings) {
    if (!confirmedEmptyKeys.has(opening.key)) continue;
    const sample = slotSamples.get(opening.key);
    if (!sample) continue;
    const score = sample.meanLuma + sample.contrast * 1.4;
    if (score < bestEmptyScore) {
      bestEmptyScore = score;
      emptyPatchCenter = opening.center;
    }
  }

  return { maskWidth: width, maskHeight: height, frameAlpha, slotSamples, emptyPatchCenter };
}

function boxFeather(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const span = 2 * r + 1;
  for (let y = 0; y < h; y += 1) {
    let sum = 0;
    for (let k = -r; k <= r; k += 1) sum += src[y * w + Math.min(Math.max(k, 0), w - 1)];
    for (let x = 0; x < w; x += 1) {
      tmp[y * w + x] = Math.round(sum / span);
      sum += src[y * w + Math.min(x + r + 1, w - 1)] - src[y * w + Math.max(x - r, 0)];
    }
  }
  for (let x = 0; x < w; x += 1) {
    let sum = 0;
    for (let k = -r; k <= r; k += 1) sum += tmp[Math.min(Math.max(k, 0), h - 1) * w + x];
    for (let y = 0; y < h; y += 1) {
      out[y * w + x] = Math.round(sum / span);
      sum += tmp[Math.min(y + r + 1, h - 1) * w + x] - tmp[Math.max(y - r, 0) * w + x];
    }
  }
  return out;
}

/**
 * Estimates repeating row/column periods and diagonal share from Sobel gradients.
 * Requires independent periodicity confidence on BOTH axes before proposing a grid.
 */
export function detectStructureFromRectified(rectified: RgbaBuffer): StructureProposal {
  const { width, height } = rectified;
  if (width < 24 || height < 24) {
    return { abstained: true, rows: 4, columns: 6, suggestedKind: "rack", confidence: 0, reason: "Image is too small to measure." };
  }

  const rowEnergy = new Float64Array(height);
  const colEnergy = new Float64Array(width);
  let orthoSum = 0;
  let diagSum = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const gx = lumaAt(rectified, x + 1, y) - lumaAt(rectified, x - 1, y);
      const gy = lumaAt(rectified, x, y + 1) - lumaAt(rectified, x, y - 1);
      const mag = Math.hypot(gx, gy);
      if (mag < 14) continue;
      rowEnergy[y] += Math.abs(gy);
      colEnergy[x] += Math.abs(gx);
      const angle = Math.abs(Math.atan2(Math.abs(gy), Math.abs(gx)));
      if (angle > 0.35 && angle < 1.22) diagSum += mag;
      else orthoSum += mag;
    }
  }

  const totalEdge = orthoSum + diagSum;
  if (totalEdge < width * height * 1.2) {
    return { abstained: true, rows: 4, columns: 6, suggestedKind: "rack", confidence: 0.1, reason: "Not enough clear shelf or divider edges in this crop." };
  }

  const diagShare = diagSum / totalEdge;
  const rowPeriod = dominantPeriod(rowEnergy, Math.max(8, Math.floor(height / 18)), Math.floor(height / 2));
  const colPeriod = dominantPeriod(colEnergy, Math.max(8, Math.floor(width / 20)), Math.floor(width / 2));

  // Require independent evidence on BOTH horizontal and vertical axes (never fake columns from strong rows).
  const minAxisConfidence = Math.min(rowPeriod.strength, colPeriod.strength);
  const confidence = Math.min(1, (rowPeriod.strength + colPeriod.strength) * 0.5);
  if (minAxisConfidence < 0.18) {
    return {
      abstained: true,
      rows: 4,
      columns: 6,
      suggestedKind: diagShare > 0.52 ? "diamond" : "rack",
      confidence: minAxisConfidence,
      reason: "Both shelf rows and column dividers need clear repeating edges to auto-detect safely.",
    };
  }

  const rows = Math.max(1, Math.min(24, Math.round(height / rowPeriod.period)));
  const columns = Math.max(1, Math.min(24, Math.round(width / colPeriod.period)));
  const suggestedKind: ContainerKind = diagShare > 0.54 ? "diamond" : "rack";
  return {
    abstained: false,
    rows,
    columns,
    suggestedKind,
    confidence,
    reason: suggestedKind === "diamond"
      ? `Detected diagonal lattice (~${rows} rows × ${columns} columns).`
      : `Detected repeating shelves (~${rows} rows × ${columns} columns).`,
  };
}

function dominantPeriod(signal: Float64Array, minLag: number, maxLag: number): { period: number; strength: number } {
  const n = signal.length;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += signal[i];
  mean /= Math.max(n, 1);

  let zeroEnergy = 0;
  for (let i = 0; i < n; i += 1) {
    const d = signal[i] - mean;
    zeroEnergy += d * d;
  }
  if (zeroEnergy < 1e-6) return { period: Math.max(minLag, 12), strength: 0 };

  let bestLag = minLag;
  let bestScore = -1;
  const upper = Math.min(maxLag, n - 2);
  for (let lag = minLag; lag <= upper; lag += 1) {
    let acc = 0;
    for (let i = 0; i < n - lag; i += 1) acc += (signal[i] - mean) * (signal[i + lag] - mean);
    const norm = acc / zeroEnergy;
    if (norm > bestScore) {
      bestScore = norm;
      bestLag = lag;
    }
  }
  return { period: bestLag, strength: Math.max(0, bestScore) };
}
