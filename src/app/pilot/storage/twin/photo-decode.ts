import type { RgbaBuffer } from "./cutout-analyzer";

/**
 * CSP-safe real-photograph decoder for the 3D Cellar Cutout Twin.
 *
 * Strictly avoids `blob:` and `data:` URLs in `<img>` tags so `img-src 'self'`
 * in `src/lib/security/content-policy.ts` is never violated.
 * Caps GPU upload size to 2,048 px on the long edge so oversized panoramas stay within
 * iPhone Safari `MAX_TEXTURE_SIZE` and GPU texture memory budgets.
 */

const MAX_ANALYSIS_SIDE = 640;
const MAX_UPLOAD_SIDE = 2048;

export type DecodedCellarPhoto = {
  width: number;
  height: number;
  texSource: TexImageSource;
  analysisBuffer: RgbaBuffer | null;
  dispose: () => void;
};

function drawResizedCanvas(source: CanvasImageSource, naturalW: number, naturalH: number, maxSide: number): HTMLCanvasElement | null {
  if (typeof document === "undefined" || naturalW <= 0 || naturalH <= 0) return null;
  const scale = Math.min(1, maxSide / Math.max(naturalW, naturalH));
  const w = Math.max(16, Math.round(naturalW * scale));
  const h = Math.max(16, Math.round(naturalH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: maxSide <= MAX_ANALYSIS_SIDE });
  if (!ctx) return null;
  try {
    ctx.drawImage(source, 0, 0, w, h);
    return canvas;
  } catch {
    return null;
  }
}

function extractAnalysisBuffer(source: CanvasImageSource, naturalW: number, naturalH: number): RgbaBuffer | null {
  const canvas = drawResizedCanvas(source, naturalW, naturalH, MAX_ANALYSIS_SIDE);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, data: imgData.data };
  } catch {
    return null;
  }
}

function cappedUploadSource(source: HTMLImageElement | ImageBitmap, naturalW: number, naturalH: number): TexImageSource {
  if (Math.max(naturalW, naturalH) <= MAX_UPLOAD_SIDE) return source;
  return drawResizedCanvas(source, naturalW, naturalH, MAX_UPLOAD_SIDE) ?? source;
}

export async function decodeSameOriginPhoto(src: string): Promise<DecodedCellarPhoto> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      const texSource = cappedUploadSource(img, width, height);
      const analysisBuffer = extractAnalysisBuffer(img, width, height);
      resolve({
        width,
        height,
        texSource,
        analysisBuffer,
        dispose: () => {
          img.src = "";
        },
      });
    };
    img.onerror = () => reject(new Error("This photo could not be loaded for the 3D twin."));
    img.src = src;
  });
}

export async function decodeLocalPhotoFile(file: File): Promise<DecodedCellarPhoto> {
  if (typeof createImageBitmap !== "function") {
    throw new Error("This browser does not support decoding local photos into WebGL.");
  }
  const bitmap = await createImageBitmap(file);
  const width = bitmap.width;
  const height = bitmap.height;
  const texSource = cappedUploadSource(bitmap, width, height);
  const analysisBuffer = extractAnalysisBuffer(bitmap, width, height);
  return {
    width,
    height,
    texSource,
    analysisBuffer,
    dispose: () => {
      try {
        bitmap.close();
      } catch {
        // Ignore already-closed bitmap.
      }
    },
  };
}
