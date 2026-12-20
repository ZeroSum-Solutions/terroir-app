// Shared helpers for the validate-bulk-import.*.test.ts suites (split out of the
// former validate-bulk-import.test.ts). Not a test file: it registers no
// tests; each suite calls afterAll(cleanupTempDirs) itself.

import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runBounded } from "../bounded-child";


// Canonical 13-column header + a minimal-but-valid data row, shared by the
// line-ending-matrix and contract tests below (they only care about
// structural parsing, not the fixture's dedup/spelling-noise logic).
export const CANONICAL_HEADER =
  "producer,name,vintage,varietal,region,country,size_ml,format,currency,quantity,unit_cost,bin,section";

export function validRow(producer: string, name: string, qty: number | string = 1): string {
  return `${producer},${name},,,,,,,,${qty},,,`;
}

// Builds a CANONICAL_HEADER-shaped row from named fields (array .join, never
// hand-counted commas — a single miscounted comma silently shifts every
// field after it, which is exactly the class of bug this whole file exists
// to catch in the importer).
export const HEADER_COLUMNS = CANONICAL_HEADER.split(",");
export function rowFields(fields: Partial<Record<(typeof HEADER_COLUMNS)[number], string | number>>): string {
  return HEADER_COLUMNS.map((col) => String(fields[col] ?? "")).join(",");
}

// Computes a valid EAN-13 check digit with the exact algorithm
// validate-bulk-import.ts itself uses, so a test-constructed barcode is
// self-consistently valid without depending on an external example value.
export function ean13(twelveDigits: string): string {
  let sum = 0;
  for (let d = 0; d < 12; d++) {
    const digit = Number(twelveDigits[d]);
    sum += d % 2 === 0 ? digit : digit * 3;
  }
  const mod = sum % 10;
  const check = mod === 0 ? 0 : 10 - mod;
  return twelveDigits + String(check);
}

export const TSX = join(process.cwd(), "node_modules", ".bin", "tsx");
export const VALIDATOR_CLI = join(process.cwd(), "scripts", "validate-bulk-import.ts");
export const GENERATOR_CLI = join(process.cwd(), "scripts", "fixtures", "generate-partner-cellar.mjs");
export const RUNNER_SH = join(process.cwd(), "scripts", "run-bulk-import-test.sh");

// Bounds for the synchronous CLI runs below (see src/test/bounded-child.ts). Short
// runs keep an 8 s bound: locally the slowest validator run takes 0.2 s and the
// slowest generator run 0.1 s, and on the hosted runner the small validator runs take
// 0.2-0.5 s. Three of those in one test still fit its 30 s timeout.
//
// The 20k-row runs stall on the hosted runner while other files run in parallel.
// A 20k-row validator run takes 0.4-0.5 s locally and 0.8-1.2 s there, but one was
// killed at 8 s. The runner (three generators and three 20k-row validator runs) takes
// 2-3 s locally and an estimated 5 s there, but one was killed at 15 s. Those kills
// only show the true time was longer, so the bounds sit well above them: 45 s for a
// 20k-row validator run (over 5x the 8 s kill) and 90 s for the runner (6x the 15 s
// kill). A real hang still fails far below the child guard's 900 s ceiling.
export const VALIDATOR_BOUND_MS = 8_000;
export const LARGE_VALIDATOR_BOUND_MS = 45_000;
export const GENERATOR_BOUND_MS = 8_000;
export const RUNNER_BOUND_MS = 90_000;

// A test or hook that starts children gets a timeout of their bounds plus this slack,
// so a stalled child fails with its own bounded-child message, not vitest's timeout.
export const TIMEOUT_SLACK_MS = 10_000;
export function timeoutAbove(...boundsMs: number[]): number {
  return boundsMs.reduce((sum, ms) => sum + ms, TIMEOUT_SLACK_MS);
}

export function runValidator(csvPath: string, manifestPath?: string, boundMs: number = VALIDATOR_BOUND_MS) {
  const args = manifestPath ? [VALIDATOR_CLI, csvPath, manifestPath] : [VALIDATOR_CLI, csvPath];
  return runBounded(TSX, args, boundMs);
}

export function runGenerator(args: string[]) {
  const result = runBounded(process.execPath, [GENERATOR_CLI, ...args], GENERATOR_BOUND_MS);
  if (result.status !== 0) {
    throw new Error(`generator CLI failed (status ${result.status}): ${result.stderr}`);
  }
  return result;
}

export const tempDirs: string[] = [];
export function tmp() {
  const d = mkdtempSync(join(tmpdir(), "validate-bulk-import-"));
  tempDirs.push(d);
  return d;
}

export function makeCleanCsv(d: string): { csvPath: string; buffer: Buffer } {
  const lines = [CANONICAL_HEADER, validRow("P1", "Wine One"), validRow("P2", "Wine Two"), validRow("P3", "Wine Three")];
  const csvPath = join(d, "clean.csv");
  writeFileSync(csvPath, lines.join("\n") + "\n");
  return { csvPath, buffer: readFileSync(csvPath) };
}

// One valid row, one row with an invalid ("banana") vintage — a real,
// manifest-taggable dirty row — and one more valid row.
export function makeThreeRowCsv(d: string): { csvPath: string; buffer: Buffer } {
  const lines = [
    CANONICAL_HEADER,
    validRow("P1", "Wine One"),
    rowFields({ producer: "P2", name: "Wine Two", vintage: "banana", quantity: "1" }),
    validRow("P3", "Wine Three"),
  ];
  const csvPath = join(d, "three-row.csv");
  writeFileSync(csvPath, lines.join("\n") + "\n");
  return { csvPath, buffer: readFileSync(csvPath) };
}

export function makeBarcodeCsv(d: string, barcodes: string[]): { csvPath: string; buffer: Buffer } {
  const header = `${CANONICAL_HEADER},barcode`;
  const producers = ["P1", "P2", "P3"];
  const names = ["Wine One", "Wine Two", "Wine Three"];
  const lines = [header, ...barcodes.map((bc, i) => `${validRow(producers[i], names[i])},${bc}`)];
  const csvPath = join(d, "barcode.csv");
  writeFileSync(csvPath, lines.join("\n") + "\n");
  return { csvPath, buffer: readFileSync(csvPath) };
}

export const HEADER_PLUS_BARCODE_COLUMNS = [...HEADER_COLUMNS, "barcode"];

export function baseCleanManifest(buffer: Buffer, overrides: Record<string, unknown> = {}) {
  return {
    generator_seed: 1,
    generator_version: "test-fixture",
    total_rows: 3,
    clean_row_count: 3,
    dirty_row_count: 0,
    csv_sha256: createHash("sha256").update(buffer).digest("hex"),
    columns: HEADER_COLUMNS,
    ...overrides,
  };
}

export function baseThreeRowManifest(buffer: Buffer, overrides: Record<string, unknown> = {}) {
  return {
    generator_seed: 1,
    generator_version: "test-fixture",
    total_rows: 3,
    clean_row_count: 2,
    dirty_row_count: 1,
    csv_sha256: createHash("sha256").update(buffer).digest("hex"),
    columns: HEADER_COLUMNS,
    dirty_rows: [{ row_index: 2, category: "bad_vintage_text" }],
    ...overrides,
  };
}

/** Call from afterAll() in each suite that uses tmp(). */
export function cleanupTempDirs() {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

