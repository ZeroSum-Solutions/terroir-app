/**
 * GLSL ES 3.00 shaders for the zero-dependency WebGL2 Real-Photo 3D Cellar Cutout Twin.
 *
 * Layer modes encoded in aFlags.x:
 *   0.0 = Front frame cutout plane (z = 0): photo warped via per-pixel homography uHomography,
 *         alpha-cut by uMask so photographed wood/stone/metal dividers occlude interior bays.
 *   1.0 = Recessed cavity walls, shelves & backplane (z < 0): camera-ray intersection with
 *         front plane P = E + (C - E) * Ez / (Ez - Cz) warped via uHomography with depth AO.
 *   2.0 = Individual 3D bottle, case face, hinged lid, barrel head, or cavity patch:
 *         stateTone < -1.5 => solid darkened empty recess (zero ghost bottle, no photo pixels)
 *         stateTone < -0.5 => confirmed-empty cavity photo patch (zero ghost bottle)
 *         stateTone >  0.5 => honest live-inventory marker for newly added/replaced bottle
 *         otherwise        => real photographed pixels sampled at aSourceUv.
 *   3.0 = Theme-driven Terroir Red search highlight or crisp ink selection rim.
 */

export const TWIN_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aWallUv;
layout(location = 2) in vec2 aSourceUv;
layout(location = 3) in vec3 aNormal;
layout(location = 4) in vec4 aFlags;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uWallAspect;

out vec3 vLocalPos;
out vec2 vWallUv;
out vec2 vSourceUv;
out vec3 vNormal;
out vec4 vFlags;

void main() {
  vec4 worldPos = uModel * vec4(aPos, 1.0);
  gl_Position = uViewProj * worldPos;
  vLocalPos = vec3(aPos.x / max(uWallAspect, 0.1) + 0.5, 0.5 - aPos.y, aPos.z);
  vWallUv = aWallUv;
  vSourceUv = aSourceUv;
  vNormal = normalize(mat3(uModel) * aNormal);
  vFlags = aFlags;
}
`;

export const TWIN_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vLocalPos;
in vec2 vWallUv;
in vec2 vSourceUv;
in vec3 vNormal;
in vec4 vFlags;

uniform sampler2D uPhoto;
uniform sampler2D uMask;
uniform mat3 uHomography;
uniform vec3 uEyeWall;
uniform vec3 uLightDir;
uniform float uHasPhoto;
uniform vec3 uLitColor;
uniform vec3 uInkColor;

out vec4 outColor;

vec2 warpPhoto(vec2 uv) {
  vec3 q = uHomography * vec3(uv, 1.0);
  return q.xy / max(q.z, 1e-5);
}

bool inUnit(vec2 p) {
  return p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0;
}

void main() {
  float layer = vFlags.x;
  float ao = vFlags.y;
  float accent = vFlags.z;
  float stateTone = vFlags.w;

  // Layer 3: Theme-driven search highlight (uLitColor) or selection rim (uInkColor).
  if (layer > 2.5) {
    vec3 col = mix(uInkColor, uLitColor, accent);
    outColor = vec4(col, clamp(ao, 0.18, 0.96));
    return;
  }

  vec3 n = normalize(vNormal);
  float ndl = max(dot(n, normalize(uLightDir)), 0.0);
  float lighting = (0.76 + 0.28 * ndl) * ao;

  // Layer 0: Real photographed front frame cutout (z = 0), or solid matte architectural panel on adjacent walls.
  if (layer < 0.5) {
    if (uHasPhoto < -0.5) {
      float edge = min(min(vWallUv.x, 1.0 - vWallUv.x), min(vWallUv.y, 1.0 - vWallUv.y));
      float inset = smoothstep(0.0, 0.035, edge);
      vec3 panel = mix(vec3(0.085, 0.082, 0.078), vec3(0.145, 0.138, 0.132), inset);
      outColor = vec4(panel * lighting, 1.0);
      return;
    }
    float maskAlpha = texture(uMask, vWallUv).r;
    if (maskAlpha < 0.08) discard;
    vec2 puv = warpPhoto(vWallUv);
    vec3 base = (uHasPhoto > 0.5 && inUnit(puv))
      ? texture(uPhoto, puv).rgb
      : vec3(0.20, 0.19, 0.18);
    if (uHasPhoto > 0.5 && !inUnit(puv)) base *= 0.45;
    outColor = vec4(base * lighting, maskAlpha);
    return;
  }

  // Layer 1: Recessed cavity walls, shelf decks, and backplane via camera-ray projection.
  if (layer < 1.5) {
    float denom = max(uEyeWall.z - vLocalPos.z, 1e-4);
    float t = uEyeWall.z / denom;
    vec2 frontUv = uEyeWall.xy + (vLocalPos.xy - uEyeWall.xy) * t;
    vec2 clampedUv = clamp(frontUv, vec2(0.002), vec2(0.998));
    vec2 puv = warpPhoto(clampedUv);
    float seen = (inUnit(frontUv) && inUnit(puv)) ? 1.0 : 0.45;
    vec3 base = (uHasPhoto > 0.5 && inUnit(puv))
      ? texture(uPhoto, puv).rgb
      : vec3(0.11, 0.10, 0.10);
    outColor = vec4(base * lighting * seen, 1.0);
    return;
  }

  // Layer 2: 3D Bottle / OWC Case / Barrel head cutout or honest cavity patch.
  vec3 base;
  if (stateTone < -1.5) {
    // Solid darkened empty recess when no confirmed empty slot exists (zero ghost bottle).
    base = vec3(0.075, 0.072, 0.070);
  } else if (stateTone > 0.5) {
    // Honest clean surface for bottles added/replaced after photo (never fakes old bottle pixels).
    base = vec3(0.84, 0.83, 0.80);
  } else {
    vec2 puv = warpPhoto(vSourceUv);
    base = (uHasPhoto > 0.5 && inUnit(puv))
      ? texture(uPhoto, puv).rgb
      : vec3(0.16, 0.15, 0.15);
    if (stateTone < -0.5) {
      base = mix(base * 0.72, vec3(0.07, 0.07, 0.07), 0.25);
    }
  }

  vec3 halfVec = normalize(normalize(uLightDir) + vec3(0.0, 0.08, 1.0));
  float spec = (stateTone < -0.5 || stateTone > 0.5) ? 0.0 : pow(max(dot(n, halfVec), 0.0), 22.0) * 0.15;
  vec3 col = base * lighting + vec3(spec);
  if (accent > 0.01) {
    col = mix(col, uLitColor, accent * 0.26);
  }
  outColor = vec4(col, 1.0);
}
`;
