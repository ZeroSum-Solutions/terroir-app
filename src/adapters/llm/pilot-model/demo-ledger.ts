import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The private demo's hard stop: 1,000 US cents, counted in millionths of a cent so no price rounds. */
export const DEMO_CAP_CENTS = 1000;
export const MICRO_PER_CENT = 1_000_000;
export const DEMO_CAP_MICRO = DEMO_CAP_CENTS * MICRO_PER_CENT;

const MAX_LEDGER_BYTES = 1_000_000;
const LOCK_WAIT_MS = 3000;
const LOCK_STALE_MS = 10_000;
const PENDING_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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
  if (!Object.entries(pending).every(([key, value]) => PENDING_KEY.test(key) && isMicro(value))) return null;
  return { version: 1, settledMicro: record.settledMicro, pending: { ...(pending as Record<string, number>) } };
}

const totalOf = (ledger: LedgerFile) => Object.values(ledger.pending).reduce((sum, value) => sum + value, ledger.settledMicro);

/** The ledger must be a plain file outside the working tree, so a checkout, a clean or a commit never touches it. */
export function isLedgerPathAllowed(path: string, repoRoot = process.cwd()): boolean {
  if (!isAbsolute(path) || path.includes("\0") || resolve(path) !== path) return false;
  // Compare real paths, so a link into the working tree is the working tree.
  const real = (value: string): string => {
    try { return realpathSync(value); } catch { return value === dirname(value) ? value : join(real(dirname(value)), basename(value)); }
  };
  const inside = relative(real(resolve(repoRoot)), real(path));
  return inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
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
    const bytes = Buffer.from(JSON.stringify(ledger));
    if (writeSync(fd, bytes) !== bytes.length) throw new Error("ledger_short_write");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };
const lockOwner = (lock: string): string | null => { try { return readFileSync(lock, "utf8"); } catch { return null; } };

/**
 * A lock is stale only when its holder's process is gone, or when it was never
 * filled in and is old. A holder that is merely slow or suspended keeps it, so a
 * waiter times out and refuses instead of taking it over and losing a reservation.
 */
function clearStaleLock(lock: string): void {
  try {
    const seen = lockOwner(lock);
    const pid = Number(/^(\d+):/.exec(seen ?? "")?.[1]);
    const dead = seen !== null && (seen === "" ? Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS : Number.isSafeInteger(pid) && pid > 0 && !alive(pid));
    if (!dead || lockOwner(lock) !== seen) return;
    const aside = `${lock}.${randomUUID()}.stale`;
    renameSync(lock, aside);
    unlinkSync(aside);
  } catch { /* another process took it */ }
}

async function withLock<T>(path: string, work: (stillHeld: () => boolean) => T): Promise<T | null> {
  const lock = `${path}.lock`;
  const token = `${process.pid}:${randomUUID()}`;
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      try { writeSync(fd, token); } finally { closeSync(fd); }
      break;
    } catch {
      clearStaleLock(lock);
      if (Date.now() - started > LOCK_WAIT_MS) return null;
      await sleep(20);
    }
  }
  try {
    return work(() => lockOwner(lock) === token);
  } finally {
    // Only the owner removes it: after a takeover the lock is someone else's.
    if (lockOwner(lock) === token) { try { unlinkSync(lock); } catch { /* already gone */ } }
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
        return await withLock(path, (stillHeld) => {
          const ledger = readLedger(path);
          if (!ledger || totalOf(ledger) + micro > DEMO_CAP_MICRO) return null;
          const id = randomUUID();
          ledger.pending[id] = micro;
          if (!stillHeld()) return null;
          writeLedger(path, ledger);
          return id;
        });
      } catch {
        return null;
      }
    },
    async settle(id, actualMicro) {
      try {
        await withLock(path, (stillHeld) => {
          const ledger = readLedger(path);
          const reserved = ledger?.pending[id];
          if (!ledger || reserved === undefined) return;
          // Only a whole non-negative number settles; anything else keeps the whole reservation.
          const settled = isMicro(actualMicro) ? actualMicro : reserved;
          delete ledger.pending[id];
          ledger.settledMicro += settled;
          if (!isMicro(ledger.settledMicro) || !stillHeld()) return;
          writeLedger(path, ledger);
        });
      } catch { /* the reservation stays, which only over-counts */ }
    },
  };
}
