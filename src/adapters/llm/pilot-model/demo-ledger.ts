import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The private demo's hard stop: 1,000 US cents, counted in millionths of a cent so no price rounds. */
export const DEMO_CAP_CENTS = 1000;
export const MICRO_PER_CENT = 1_000_000;
export const DEMO_CAP_MICRO = DEMO_CAP_CENTS * MICRO_PER_CENT;

const MAX_LEDGER_BYTES = 1_000_000;
const LOCK_WAIT_MS = 3000;
const LOCK_STALE_MS = 10_000;

type LedgerFile = { version: 1; settledMicro: number; pending: Record<string, number> };

export type DemoLedger = Readonly<{
  /** Whole cents still free, or null when the ledger is missing, unreadable or damaged. */
  remainingCents(): number | null;
  /** Writes the worst case before a call. Null means refuse: over the cap, locked out or damaged. */
  reserve(micro: number): Promise<string | null>;
  /** Settles one reservation at what the provider reported. Null keeps the whole reservation. */
  settle(id: string, actualMicro: number | null): Promise<void>;
}>;

const isMicro = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function parseLedger(text: string): LedgerFile | null {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return null; }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (keys !== "pending,settledMicro,version" || record.version !== 1 || !isMicro(record.settledMicro)) return null;
  const pending = record.pending;
  if (typeof pending !== "object" || pending === null || Array.isArray(pending)) return null;
  if (!Object.values(pending).every(isMicro)) return null;
  return { version: 1, settledMicro: record.settledMicro, pending: { ...(pending as Record<string, number>) } };
}

const totalOf = (ledger: LedgerFile) => Object.values(ledger.pending).reduce((sum, value) => sum + value, ledger.settledMicro);

/** The ledger must be a plain file outside the working tree, so a checkout, a clean or a commit never touches it. */
export function isLedgerPathAllowed(path: string, repoRoot = process.cwd()): boolean {
  if (!isAbsolute(path) || path.includes("\0") || resolve(path) !== path) return false;
  const inside = relative(resolve(repoRoot), path);
  return inside.startsWith("..") || isAbsolute(inside);
}

function readLedger(path: string): LedgerFile | null {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > MAX_LEDGER_BYTES) return null;
    return parseLedger(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function writeLedger(path: string, ledger: LedgerFile): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeSync(fd, JSON.stringify(ledger));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}

async function withLock<T>(path: string, work: () => T): Promise<T | null> {
  const lock = `${path}.lock`;
  const started = Date.now();
  for (;;) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      break;
    } catch {
      try {
        if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
      } catch { /* another process took it */ }
      if (Date.now() - started > LOCK_WAIT_MS) return null;
      await sleep(20);
    }
  }
  try {
    return work();
  } finally {
    try { unlinkSync(lock); } catch { /* already gone */ }
  }
}

/**
 * The spend ledger: one JSON file that survives restarts, changed only under a
 * lock file, by whole-file replace. It is never created here: a missing file is
 * a refusal, so a deleted ledger cannot reset the cap.
 */
export function openDemoLedger(path: string, repoRoot = process.cwd()): DemoLedger | null {
  if (!isLedgerPathAllowed(path, repoRoot) || !existsSync(dirname(path))) return null;
  return {
    remainingCents() {
      const ledger = readLedger(path);
      return ledger ? Math.max(0, Math.floor((DEMO_CAP_MICRO - totalOf(ledger)) / MICRO_PER_CENT)) : null;
    },
    async reserve(micro) {
      if (!isMicro(micro) || micro === 0) return null;
      try {
        return await withLock(path, () => {
          const ledger = readLedger(path);
          if (!ledger || totalOf(ledger) + micro > DEMO_CAP_MICRO) return null;
          const id = randomUUID();
          ledger.pending[id] = micro;
          writeLedger(path, ledger);
          return id;
        });
      } catch {
        return null;
      }
    },
    async settle(id, actualMicro) {
      try {
        await withLock(path, () => {
          const ledger = readLedger(path);
          const reserved = ledger?.pending[id];
          if (!ledger || reserved === undefined) return;
          delete ledger.pending[id];
          ledger.settledMicro += actualMicro === null ? reserved : actualMicro;
          writeLedger(path, ledger);
        });
      } catch { /* the reservation stays, which only over-counts */ }
    },
  };
}
