import type { Row } from "@/domains/pilot/storage/port";
import { isPilotVisibilityCheck, SIGNED_OUT_EVENT } from "@/lib/pilot/navigation-events";
import {
  sanitizedSceneExportSchema,
  twinSceneDocumentSchema,
  TWIN_SCENE_VERSION,
  type SanitizedSceneExport,
  type SceneBinding,
  type TwinSceneDocument,
} from "./scene-types";

/**
 * Device-local IndexedDB persistence for 3D Cutout Twin scenes, scoped strictly by
 * `(accountId, tenantId, unitId, mediaId)` with explicit save outcomes and module-level
 * session cleanup that ignores visibility checks and purges only on genuine sign-out/switch.
 */

const DB_NAME = "terroir-cellar-twin-v1";
const STORE_NAME = "scenes";

type StoredRecord = {
  storageKey: string;
  accountId: string;
  tenantId: string;
  unitId: string;
  mediaId: string;
  scene: TwinSceneDocument;
};

export type SaveSceneOutcome =
  | { ok: true; durable: boolean }
  | { ok: false; error: string };

const memoryStore = new Map<string, StoredRecord>();
let sessionGeneration = 0;
let sessionBridgeInstalled = false;

export function sceneStorageKey(binding: SceneBinding): string {
  return `${binding.accountId}::${binding.tenantId}::${binding.unitId}::${binding.mediaId}`;
}

function hasIndexedDb(): boolean {
  return typeof globalThis !== "undefined" && typeof globalThis.indexedDB !== "undefined";
}

/** Installs one process-wide session cleanup listener so scenes purge even after returning to 2D. */
export function ensureTwinSessionCleanup(): void {
  if (sessionBridgeInstalled || typeof window === "undefined") return;
  sessionBridgeInstalled = true;
  const purge = (event: Event) => {
    if (isPilotVisibilityCheck(event)) return;
    void clearAllTwinScenes();
  };
  window.addEventListener("terroir:session-changed", purge);
  window.addEventListener(SIGNED_OUT_EVENT, purge);
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = globalThis.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "storageKey" });
          store.createIndex("by_account", "accountId", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadTwinScene(binding: SceneBinding): Promise<TwinSceneDocument | null> {
  ensureTwinSessionCleanup();
  const gen = sessionGeneration;
  const key = sceneStorageKey(binding);
  const db = await openDb();
  if (db) {
    const fromDb = await new Promise<TwinSceneDocument | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => {
          db.close();
          const record = req.result as StoredRecord | undefined;
          if (!record) return resolve(null);
          const parsed = twinSceneDocumentSchema.safeParse(record.scene);
          if (!parsed.success) return resolve(null);
          if (gen === sessionGeneration) memoryStore.set(key, { ...record, scene: parsed.data });
          resolve(parsed.data);
        };
        req.onerror = () => { db.close(); resolve(null); };
      } catch {
        db.close();
        resolve(null);
      }
    });
    if (gen !== sessionGeneration) return null;
    if (fromDb) return fromDb;
  }
  return gen === sessionGeneration ? (memoryStore.get(key)?.scene ?? null) : null;
}

export async function saveTwinScene(binding: SceneBinding, scene: TwinSceneDocument): Promise<SaveSceneOutcome> {
  ensureTwinSessionCleanup();
  const gen = sessionGeneration;
  const parsed = twinSceneDocumentSchema.safeParse(scene);
  if (!parsed.success) return { ok: false, error: "Scene details did not pass validation and were not saved." };

  const record: StoredRecord = {
    storageKey: sceneStorageKey(binding),
    ...binding,
    scene: { ...parsed.data, updatedAt: new Date().toISOString() },
  };
  if (gen === sessionGeneration) memoryStore.set(record.storageKey, record);

  const db = await openDb();
  if (!db) return { ok: true, durable: false };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => { db.close(); resolve({ ok: true, durable: true }); };
      tx.onerror = () => { db.close(); resolve({ ok: false, error: "Device storage rejected the save." }); };
      tx.onabort = () => { db.close(); resolve({ ok: false, error: "Device storage aborted the save." }); };
    } catch {
      db.close();
      resolve({ ok: false, error: "Could not write to device storage." });
    }
  });
}

export async function forgetTwinScene(binding: SceneBinding): Promise<boolean> {
  const key = sceneStorageKey(binding);
  memoryStore.delete(key);
  const db = await openDb();
  if (!db) return true;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
      tx.onabort = () => { db.close(); resolve(false); };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function clearAccountScenes(accountId: string): Promise<void> {
  sessionGeneration += 1;
  for (const [key, rec] of memoryStore.entries()) {
    if (rec.accountId === accountId) memoryStore.delete(key);
  }
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const req = tx.objectStore(STORE_NAME).index("by_account").openCursor(IDBKeyRange.only(accountId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); resolve(); };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearAllTwinScenes(): Promise<void> {
  sessionGeneration += 1;
  memoryStore.clear();
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); resolve(); };
    } catch {
      db.close();
      resolve();
    }
  });
}

/** Strips bottle IDs, unit IDs, filenames, unit names, and private notes for safe export. */
export function exportSanitizedScene(scene: TwinSceneDocument, studioRows?: readonly Row[]): SanitizedSceneExport {
  return {
    version: TWIN_SCENE_VERSION,
    exportedAt: new Date().toISOString(),
    corners: scene.corners,
    cornersFromImport: scene.cornersFromImport,
    settings: scene.settings,
    ...(studioRows ? { studioRows: [...studioRows] } : {}),
    zones: scene.zones.map((z, idx) => ({ ...z, label: `Zone ${idx + 1}` })),
    customPolygons: scene.customPolygons,
    walls: scene.walls.map(({ wallId, placement, widthRatio, heightRatio }, idx) => ({
      wallId,
      name: `Wall ${idx + 1}`,
      placement,
      widthRatio,
      heightRatio,
    })),
  };
}

export function importSanitizedScene(
  rawText: string,
  base: TwinSceneDocument,
): { ok: true; scene: TwinSceneDocument; studioRows?: Row[] } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "This scene file is not valid JSON." };
  }
  const parsed = sanitizedSceneExportSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: "This file does not match Terroir’s 3D scene format." };

  return {
    ok: true,
    studioRows: parsed.data.studioRows,
    scene: {
      ...base,
      updatedAt: new Date().toISOString(),
      corners: parsed.data.corners,
      cornersFromImport: parsed.data.cornersFromImport,
      settings: parsed.data.settings,
      zones: parsed.data.zones,
      customPolygons: parsed.data.customPolygons,
      walls: parsed.data.walls.map((w) => ({ ...w, unitId: null })),
      // Invalidate previous opening-bound snapshots/metadata so imported geometry never mismatches old slots.
      photoSnapshot: null,
      barrels: {},
      cases: {},
    },
  };
}
