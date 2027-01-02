import type { Corners } from "@/domains/pilot/storage/port";
import {
  homographyFromCorners,
  invertMat4,
  lookAtMat4,
  mat3ToGl,
  multiplyMat4,
  perspectiveMat4,
  unprojectToWallPlane,
  wallModelMat4,
  type Mat4,
  type Vec3,
} from "./homography";
import { buildWallMesh, VERTEX_STRIDE, type MeshBuildInput } from "./gl-mesh";
import { TWIN_FRAGMENT_SHADER, TWIN_VERTEX_SHADER } from "./gl-shaders";
import { pickOpeningInWall } from "./openings";
import type { OpeningGeometry, RoomWall } from "./scene-types";

/**
 * Zero-dependency WebGL2 Real-Photo 3D Cellar Cutout Renderer.
 *
 * Guarantees:
 *  - True 3D ray-plane picking (`unprojectToWallPlane` + `pointInPolygon`, returning `null` outside wall).
 *  - Demand-driven rendering (zero idle RAF loops); DPR capped at 1.5.
 *  - Opaque `alpha: false` context with theme-driven uniforms (`uLitColor`, `uInkColor`).
 *  - Full context-loss & context-restored recovery via `onRestored` callback.
 *  - Unphotographed adjacent room walls never duplicate the primary photo or bottles.
 */

export type TwinCameraState = {
  yawDeg: number;
  pitchDeg: number;
  zoom: number;
  panX: number;
  panY: number;
};

export const DEFAULT_CAMERA: TwinCameraState = {
  yawDeg: -5,
  pitchDeg: 3,
  zoom: 1,
  panX: 0,
  panY: 0,
};

type Uniforms = {
  viewProj: WebGLUniformLocation | null;
  model: WebGLUniformLocation | null;
  wallAspect: WebGLUniformLocation | null;
  homography: WebGLUniformLocation | null;
  eyeWall: WebGLUniformLocation | null;
  lightDir: WebGLUniformLocation | null;
  hasPhoto: WebGLUniformLocation | null;
  litColor: WebGLUniformLocation | null;
  inkColor: WebGLUniformLocation | null;
  photo: WebGLUniformLocation | null;
  mask: WebGLUniformLocation | null;
};

function parseCssHexRgb(value: string, fallback: Vec3): Vec3 {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export class CellarTwinRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private ibo: WebGLBuffer | null = null;
  private photoTex: WebGLTexture | null = null;
  private maskTex: WebGLTexture | null = null;
  private uniforms: Uniforms | null = null;
  private hasPhoto = false;
  private opaqueCount = 0;
  private frameOffset = 0;
  private frameCount = 0;
  private wallAspect = 1.3;
  private homographyGl: Float32Array<ArrayBuffer> = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  private eyeWall: Vec3 = [0.5, 0.5, 1.85];
  private lastViewProj: Mat4 = perspectiveMat4(0.7, 1.3, 0.05, 20);
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onContextLost?: () => void,
    private readonly onContextRestored?: () => void,
  ) {
    this.canvas.addEventListener("webglcontextlost", this.handleLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleRestored, false);
    this.init();
  }

  get ready(): boolean {
    return this.gl !== null && this.program !== null && !this.disposed;
  }

  private handleLost = (event: Event) => {
    event.preventDefault();
    this.gl = null;
    this.hasPhoto = false;
    this.onContextLost?.();
  };

  private handleRestored = () => {
    if (this.disposed) return;
    this.init();
    if (this.ready) this.onContextRestored?.();
  };

  private init() {
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: true, powerPreference: "high-performance" });
    if (!gl) return;
    const vs = compileShader(gl, gl.VERTEX_SHADER, TWIN_VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, TWIN_FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    this.gl = gl;
    this.program = program;
    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
    this.photoTex = createDefaultTexture(gl, new Uint8Array([38, 36, 34, 255]), 1, 1, gl.RGBA);
    this.maskTex = createDefaultTexture(gl, new Uint8Array([255]), 1, 1, gl.R8);
    this.uniforms = {
      viewProj: gl.getUniformLocation(program, "uViewProj"),
      model: gl.getUniformLocation(program, "uModel"),
      wallAspect: gl.getUniformLocation(program, "uWallAspect"),
      homography: gl.getUniformLocation(program, "uHomography"),
      eyeWall: gl.getUniformLocation(program, "uEyeWall"),
      lightDir: gl.getUniformLocation(program, "uLightDir"),
      hasPhoto: gl.getUniformLocation(program, "uHasPhoto"),
      litColor: gl.getUniformLocation(program, "uLitColor"),
      inkColor: gl.getUniformLocation(program, "uInkColor"),
      photo: gl.getUniformLocation(program, "uPhoto"),
      mask: gl.getUniformLocation(program, "uMask"),
    };

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const strideBytes = VERTEX_STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, strideBytes, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, strideBytes, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, strideBytes, 20);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, strideBytes, 28);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, strideBytes, 40);
    gl.bindVertexArray(null);
  }

  uploadPhoto(source: TexImageSource | null) {
    const gl = this.gl;
    if (!gl || !this.photoTex) return;
    if (!source) {
      this.hasPhoto = false;
      return;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.getError();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (gl.getError() !== gl.NO_ERROR) {
      this.hasPhoto = false;
      return;
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.hasPhoto = true;
  }

  uploadMask(alphaBytes: Uint8Array, width: number, height: number) {
    const gl = this.gl;
    if (!gl || !this.maskTex) return;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, alphaBytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  updateScene(corners: Corners, eyeDistance: number, eyeOffset: readonly [number, number], meshInput: MeshBuildInput) {
    const gl = this.gl;
    if (!gl || !this.vbo || !this.ibo) return;
    this.wallAspect = meshInput.wallAspect;
    this.homographyGl = mat3ToGl(homographyFromCorners(corners));
    this.eyeWall = [eyeOffset[0], eyeOffset[1], Math.max(eyeDistance, 0.7)];

    const mesh = buildWallMesh(meshInput);
    this.opaqueCount = mesh.opaqueIndexCount;
    this.frameOffset = mesh.frameIndexOffset;
    this.frameCount = mesh.frameIndexCount;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.DYNAMIC_DRAW);
  }

  render(camera: TwinCameraState, walls: readonly RoomWall[] = []) {
    const gl = this.gl;
    if (!gl || !this.program || !this.vao || !this.uniforms) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    const css = typeof window !== "undefined" ? getComputedStyle(document.documentElement) : null;
    const litRgb = parseCssHexRgb(css?.getPropertyValue("--t-lit") ?? "", [0.894, 0.161, 0.059]);
    const inkRgb = parseCssHexRgb(css?.getPropertyValue("--t-ink") ?? "", [0.05, 0.05, 0.05]);

    gl.viewport(0, 0, width, height);
    gl.clearColor(0.055, 0.052, 0.05, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    const aspect = width / height;
    const baseDist = (Math.max(1, this.wallAspect / Math.max(aspect, 0.5)) * 1.48) / Math.max(camera.zoom, 0.5);
    const yaw = (camera.yawDeg * Math.PI) / 180;
    const pitch = (camera.pitchDeg * Math.PI) / 180;
    const target: Vec3 = [camera.panX * this.wallAspect * 0.45, -camera.panY * 0.45, -0.05];
    const eye: Vec3 = [
      target[0] + Math.sin(yaw) * Math.cos(pitch) * baseDist,
      target[1] + Math.sin(pitch) * baseDist,
      target[2] + Math.cos(yaw) * Math.cos(pitch) * baseDist,
    ];

    const proj = perspectiveMat4((42 * Math.PI) / 180, aspect, 0.04, 24);
    const view = lookAtMat4(eye, target);
    const viewProj = multiplyMat4(proj, view);
    this.lastViewProj = viewProj;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.uniform1i(this.uniforms.photo, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(this.uniforms.mask, 1);

    gl.uniformMatrix4fv(this.uniforms.viewProj, false, viewProj);
    gl.uniform1f(this.uniforms.wallAspect, this.wallAspect);
    gl.uniformMatrix3fv(this.uniforms.homography, false, this.homographyGl);
    gl.uniform3fv(this.uniforms.eyeWall, this.eyeWall);
    gl.uniform3f(this.uniforms.lightDir, Math.sin(yaw) * 0.45 + 0.2, 0.55, 0.85);
    gl.uniform3fv(this.uniforms.litColor, litRgb);
    gl.uniform3fv(this.uniforms.inkColor, inkRgb);

    // Draw photographed primary wall first; unphotographed adjacent room walls render as neutral architectural framing only (never duplicating bottles).
    const roomEntries = computeRoomEntries(walls, this.wallAspect);
    for (const entry of roomEntries) {
      gl.uniformMatrix4fv(this.uniforms.model, false, entry.model);
      gl.uniform1f(this.uniforms.hasPhoto, entry.isPrimary ? (this.hasPhoto ? 1 : 0) : -1);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      if (entry.isPrimary && this.opaqueCount > 0) {
        gl.drawElements(gl.TRIANGLES, this.opaqueCount, gl.UNSIGNED_INT, 0);
      }
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      if (this.frameCount > 0) {
        gl.drawElements(gl.TRIANGLES, this.frameCount, gl.UNSIGNED_INT, this.frameOffset * 4);
      }
    }

    gl.bindVertexArray(null);
  }

  /** True 3D ray-plane unprojection picking against the active front wall plane (returns null outside the wall). */
  pickOpening(clientX: number, clientY: number, openings: readonly OpeningGeometry[]): OpeningGeometry | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    const inv = invertMat4(this.lastViewProj);
    if (!inv) return null;
    const hit = unprojectToWallPlane(inv, ndcX, ndcY, 0);
    if (!hit) return null;
    const u = hit[0] / Math.max(this.wallAspect, 0.1) + 0.5;
    const v = 0.5 - hit[1];
    return pickOpeningInWall(openings, { x: u, y: v });
  }

  dispose() {
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleRestored);
    const gl = this.gl;
    if (!gl) return;
    if (this.photoTex) gl.deleteTexture(this.photoTex);
    if (this.maskTex) gl.deleteTexture(this.maskTex);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.ibo) gl.deleteBuffer(this.ibo);
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.program) gl.deleteProgram(this.program);
    this.gl = null;
  }
}

function computeRoomEntries(walls: readonly RoomWall[], baseAspect: number): { model: Mat4; isPrimary: boolean }[] {
  if (walls.length <= 1) return [{ model: wallModelMat4(0, 0, 0, 0), isPrimary: true }];
  const counts = { straight: 0, left_turn: 0, right_turn: 0, opposite: 0 };
  const half = baseAspect * 0.52;
  return walls.map((wall, idx) => {
    if (idx === 0) return { model: wallModelMat4(0, 0, 0, 0, wall.widthRatio, wall.heightRatio), isPrimary: true };
    const slot = counts[wall.placement]++;
    const step = baseAspect * 1.04;
    if (wall.placement === "straight") {
      return { model: wallModelMat4((slot + 1) * step, 0, 0, 0, wall.widthRatio, wall.heightRatio), isPrimary: false };
    }
    if (wall.placement === "left_turn") {
      return { model: wallModelMat4(-half, 0, half + slot * step, Math.PI / 2, wall.widthRatio, wall.heightRatio), isPrimary: false };
    }
    if (wall.placement === "right_turn") {
      return { model: wallModelMat4(half, 0, half + slot * step, -Math.PI / 2, wall.widthRatio, wall.heightRatio), isPrimary: false };
    }
    // Place opposite wall behind the primary wall plane so it never blocks a frontal camera.
    return { model: wallModelMat4(slot * step, 0, -baseAspect * 1.15, Math.PI, wall.widthRatio, wall.heightRatio), isPrimary: false };
  });
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createDefaultTexture(gl: WebGL2RenderingContext, data: Uint8Array, w: number, h: number, internal: number): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  const fmt = internal === gl.R8 ? gl.RED : gl.RGBA;
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, internal === gl.R8 ? 1 : 4);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, fmt, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex;
}
