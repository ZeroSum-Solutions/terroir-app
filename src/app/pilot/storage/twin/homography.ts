import type { Corners } from "@/domains/pilot/storage/port";
import { WHOLE } from "../photo-fit";
import type { Point2D } from "./scene-types";

/**
 * Projective homography, camera-ray cavity projection, and 4x4 matrix math + ray unprojection
 * for the zero-dependency WebGL2 cutout twin.
 */

export type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export type Mat4 = Float32Array<ArrayBuffer>;
export type Vec3 = readonly [number, number, number];

export function projectiveDepth(corners: Corners): readonly [number, number] {
  const [a, b, c, d] = corners.map(({ x, y }) => ({ x: x / WHOLE, y: y / WHOLE }));
  const rx = b.x - c.x;
  const ry = b.y - c.y;
  const bx = d.x - c.x;
  const by = d.y - c.y;
  const sx = a.x - b.x - d.x + c.x;
  const sy = a.y - b.y - d.y + c.y;
  const turn = rx * by - ry * bx;
  if (Math.abs(turn) < 1e-12) return [0, 0];
  return [(sx * by - sy * bx) / turn, (rx * sy - ry * sx) / turn];
}

export function homographyFromCorners(corners: Corners): Mat3 {
  const [a, b, , d] = corners.map(({ x, y }) => ({ x: x / WHOLE, y: y / WHOLE }));
  const [g, h] = projectiveDepth(corners);
  return [
    b.x * (1 + g) - a.x, d.x * (1 + h) - a.x, a.x,
    b.y * (1 + g) - a.y, d.y * (1 + h) - a.y, a.y,
    g, h, 1,
  ];
}

/** Estimates the wall's visual width/height ratio from its fitted quadrilateral corners. */
export function aspectFromCorners(corners: Corners, photoWidth: number, photoHeight: number): number {
  const sx = Math.max(photoWidth, 1);
  const sy = Math.max(photoHeight, 1);
  const [a, b, c, d] = corners.map(({ x, y }) => ({ x: (x / WHOLE) * sx, y: (y / WHOLE) * sy }));
  const topW = Math.hypot(b.x - a.x, b.y - a.y);
  const botW = Math.hypot(c.x - d.x, c.y - d.y);
  const leftH = Math.hypot(d.x - a.x, d.y - a.y);
  const rightH = Math.hypot(c.x - b.x, c.y - b.y);
  const w = (topW + botW) * 0.5;
  const h = Math.max((leftH + rightH) * 0.5, 1);
  return Math.min(Math.max(w / h, 0.45), 2.8);
}

export function invertMat3(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  return [A * inv, D * inv, G * inv, B * inv, E * inv, H * inv, C * inv, F * inv, I * inv];
}

export function applyHomography(m: Mat3, x: number, y: number): Point2D {
  const w = m[6] * x + m[7] * y + m[8];
  const safeW = Math.abs(w) < 1e-9 ? 1e-9 : w;
  return {
    x: (m[0] * x + m[1] * y + m[2]) / safeW,
    y: (m[3] * x + m[4] * y + m[5]) / safeW,
  };
}

export function projectCavityPointToFront(eye: Vec3, point: Vec3): Point2D {
  const denom = eye[2] - point[2];
  if (Math.abs(denom) < 1e-6) return { x: point[0], y: point[1] };
  const t = eye[2] / denom;
  return {
    x: eye[0] + (point[0] - eye[0]) * t,
    y: eye[1] + (point[1] - eye[1]) * t,
  };
}

export function mat3ToGl(m: Mat3): Float32Array<ArrayBuffer> {
  return new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
}

export function perspectiveMat4(fovRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(aspect, 0.1);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

export function lookAtMat4(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Mat4 {
  let zx = eye[0] - target[0]; let zy = eye[1] - target[1]; let zz = eye[2] - target[2];
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen; zy /= zLen; zz /= zLen;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xy /= xLen; xz /= xLen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const out = new Float32Array(16);
  out[0] = xx; out[1] = yx; out[2] = zx;
  out[4] = xy; out[5] = yy; out[6] = zy;
  out[8] = xz; out[9] = yz; out[10] = zz;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

export function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[row] * b[col * 4] +
        a[4 + row] * b[col * 4 + 1] +
        a[8 + row] * b[col * 4 + 2] +
        a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

/** Exact column-major 4x4 matrix inversion for ray unprojection picking. */
export function invertMat4(m: Mat4): Mat4 | null {
  const inv = new Float32Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];

  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (Math.abs(det) < 1e-10) return null;
  const s = 1 / det;
  for (let i = 0; i < 16; i += 1) inv[i] *= s;
  return inv;
}

/** Unprojects NDC (x, y in [-1, 1]) onto the front wall plane `z = planeZ` in world space. */
export function unprojectToWallPlane(viewProjInv: Mat4, ndcX: number, ndcY: number, planeZ = 0): Vec3 | null {
  const unproj = (z: number): Vec3 | null => {
    const x = viewProjInv[0] * ndcX + viewProjInv[4] * ndcY + viewProjInv[8] * z + viewProjInv[12];
    const y = viewProjInv[1] * ndcX + viewProjInv[5] * ndcY + viewProjInv[9] * z + viewProjInv[13];
    const wz = viewProjInv[2] * ndcX + viewProjInv[6] * ndcY + viewProjInv[10] * z + viewProjInv[14];
    const w = viewProjInv[3] * ndcX + viewProjInv[7] * ndcY + viewProjInv[11] * z + viewProjInv[15];
    if (Math.abs(w) < 1e-7) return null;
    return [x / w, y / w, wz / w];
  };
  const nearPt = unproj(-1);
  const farPt = unproj(1);
  if (!nearPt || !farPt) return null;
  const dz = farPt[2] - nearPt[2];
  if (Math.abs(dz) < 1e-7) return null;
  const t = (planeZ - nearPt[2]) / dz;
  if (t < 0) return null;
  return [nearPt[0] + (farPt[0] - nearPt[0]) * t, nearPt[1] + (farPt[1] - nearPt[1]) * t, planeZ];
}

export function wallModelMat4(tx: number, ty: number, tz: number, yawRad: number, scaleX = 1, scaleY = 1): Mat4 {
  const c = Math.cos(yawRad);
  const s = Math.sin(yawRad);
  const out = new Float32Array(16);
  out[0] = c * scaleX; out[2] = -s * scaleX;
  out[5] = scaleY;
  out[8] = s; out[10] = c;
  out[12] = tx; out[13] = ty; out[14] = tz; out[15] = 1;
  return out;
}
