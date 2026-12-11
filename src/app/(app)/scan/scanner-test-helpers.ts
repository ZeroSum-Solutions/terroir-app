import { act } from "react";
import { vi } from "vitest";
import type { BottleScanResult, Scan } from "@/lib/scanner/types";

// Shared fixtures and DOM helpers for the scanner.*.test.tsx suites (split out
// of the former scanner.test.tsx). The vi.mock() calls stay in each suite
// because vitest hoists them per test file.

export const invoiceResult: Scan = {
  source: {
    distributor: "Test Distributor",
    invoiceNo: "INV-1",
    invoiceDate: "2026-08-20",
    parsedAt: "2026-08-20T12:00:00.000Z",
  },
  items: [
    {
      id: "item-1",
      name: "Test Wine",
      producer: "Test Producer",
      vintage: 2022,
      varietal: "Pinot Noir",
      region: "Willamette Valley",
      qty: 1,
      unitCost: 24,
      currency: "USD",
      format: "750ml",
      confidence: 0.95,
    },
  ],
  edits: {},
  quality: {
    avgConfidence: 0.95,
    lowConfidenceItems: 0,
    totalItems: 1,
    manualFallbackTriggered: false,
  },
};

export const bottleResult: BottleScanResult = {
  candidates: [
    {
      name: "Test Pinot Noir",
      producer: "Test Producer",
      vintage: 2022,
      varietal: "Pinot Noir",
      region: "Willamette Valley",
      country: "United States",
      format: null,
      confidence: 0.95,
      lowFields: [],
      notes: null,
    },
  ],
  parsedAt: "2026-08-20T12:00:00.000Z",
};

/** Live binding: reassigned by prepareContainer(), read by the suites. */
export let container: HTMLDivElement;

/** Stubs storage and mounts a fresh container; the suite owns its React root. */
export function prepareContainer(): HTMLDivElement {
  vi.stubGlobal("Storage", MemoryStorage);
  vi.stubGlobal("localStorage", new MemoryStorage());
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  return container;
}

/** The container/global half of the shared afterEach (the suite unmounts its root first). */
export function cleanupContainer() {
  container?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export async function selectReadyFile(file: File) {
  await selectReadyFiles([file]);
}

export async function selectReadyFiles(files: File[]) {
  // ReadyView renders the camera input first, then the upload input — the
  // upload input is the "Upload file" / multi-file path exercised here.
  const input = [...container.querySelectorAll<HTMLInputElement>('input[type="file"]')].at(-1);
  if (!input) throw new Error("Could not find ready-state file input");
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

export async function selectCameraFile(file: File) {
  // The camera-origin input is the FIRST file input ReadyView renders
  // (accept="image/*" capture="environment") — distinct from the general
  // upload input "Upload file" targets.
  const input = container.querySelectorAll<HTMLInputElement>('input[type="file"]')[0];
  if (!input) throw new Error("Could not find camera input");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

export function fileWithSize(name: string, type: string, size: number): File {
  const file = new File(["stub"], name, { type });
  Object.defineProperty(file, "size", { configurable: true, value: size });
  return file;
}

export async function clickButton(name: string) {
  const button = buttonNamed(name);
  await act(async () => button.click());
}

export async function clickButtonByTitle(title: string) {
  const button = container.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
  if (!button) throw new Error(`Could not find button titled ${title}`);
  await act(async () => button.click());
}

export function buttonNamed(name: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!button) throw new Error(`Could not find button named ${name}`);
  return button;
}

export function linkNamed(name: string): HTMLAnchorElement {
  const link = [...container.querySelectorAll<HTMLAnchorElement>("a")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!link) throw new Error(`Could not find link named ${name}`);
  return link;
}

export function findRegion(role: "alert" | "status", text: string): HTMLElement {
  const region = [...container.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find(
    (candidate) => candidate.textContent?.includes(text),
  );
  if (!region) throw new Error(`Could not find ${role} containing ${text}`);
  return region;
}

export function progressbar(): HTMLElement {
  const element = container.querySelector<HTMLElement>('[role="progressbar"]');
  if (!element) throw new Error("Could not find progressbar");
  return element;
}

export function responseWithJson<T>(json: Promise<T>): Response {
  return {
    ok: true,
    status: 200,
    json: () => json,
  } as Response;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  clear() {
    this.values.clear();
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}
