// Read-only database access for `backup:local` and `backup:verify`: one connection
// service in a private file, one exported snapshot, and a few JSON reads. PG* variables
// are set only for the child processes; the candidate guards refuse them in this one.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

import { RESTORE_LONG_STEP_TIMEOUT_MS, assertScratchRestoreTarget, run } from "../restore-drill.mjs";

export const SERVICE_NAME = "terroir_backup";
const SNAPSHOT_ID = /^[0-9A-Fa-f-]+$/;
const PSQL_FLAGS = ["-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1"];

/** Writes the libpq service file (mode 0600). Only a loopback host is accepted. */
export function writeServiceFile(file, { host, port, user, password }) {
  assertScratchRestoreTarget(host);
  writeFileSync(file, `[${SERVICE_NAME}]\nhost=${host}\nport=${port}\ndbname=postgres\nuser=${user}\npassword=${password}\nsslmode=disable\n`,
    { encoding: "utf8", mode: 0o600, flag: "wx" });
}

/** The environment of a database child. UTC keeps timestamp text, and so checksums, equal on both sides. */
export function databaseEnv(serviceFile, snapshot, extra = {}) {
  const base = Object.fromEntries(["HOME", "PATH", "TMPDIR", "LANG"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  return {
    ...base, PGSERVICEFILE: serviceFile, PGSERVICE: SERVICE_NAME, PGTZ: "UTC", PGCONNECT_TIMEOUT: "10",
    ...(snapshot ? { BACKUP_SNAPSHOT_ID: snapshot } : {}), ...extra,
  };
}

/** Opens a read-only transaction, exports its snapshot and holds it until close(). */
export async function openSnapshot(serviceFile, { timeoutMs = 60_000 } = {}) {
  const child = spawn("psql", [`service=${SERVICE_NAME}`, ...PSQL_FLAGS], { env: databaseEnv(serviceFile), stdio: ["pipe", "pipe", "pipe"] });
  const close = () => {
    child.stdin.destroy();
    child.kill("SIGKILL");
  };
  let errors = "";
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => undefined);
  try {
    const id = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("the database did not export a snapshot in time")), timeoutMs);
      const fail = (why) => { clearTimeout(timer); reject(new Error(`the snapshot session failed: ${why}`)); };
      child.once("error", (error) => fail(error.message));
      child.once("close", (code) => fail(errors.trim() || `psql exited with ${code}`));
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (!output.includes("\n")) return;
        clearTimeout(timer);
        resolve(output.split("\n")[0].trim());
      });
      child.stdin.write("set idle_in_transaction_session_timeout = 0;\nset statement_timeout = 0;\n"
        + "begin isolation level repeatable read read only;\nselect pg_catalog.pg_export_snapshot();\n");
    });
    if (!SNAPSHOT_ID.test(id)) throw new Error("the database returned a malformed snapshot id");
    return { id, close };
  } catch (error) {
    close();
    throw error;
  }
}

function readJson(serviceFile, snapshot, sql, step) {
  if (snapshot && !SNAPSHOT_ID.test(snapshot)) throw new Error("the snapshot id has an invalid format");
  const statement = snapshot
    ? `begin isolation level repeatable read read only;\nset transaction snapshot '${snapshot}';\n${sql};\ncommit` : sql;
  return JSON.parse(step("psql", [`service=${SERVICE_NAME}`, ...PSQL_FLAGS, "-c", statement],
    { env: databaseEnv(serviceFile), maxBuffer: 256 * 1024 * 1024, timeout: RESTORE_LONG_STEP_TIMEOUT_MS }));
}

// What the database says about stored files: the storage rows, the bottle photos
// with their recorded digests, and the image addresses of invoice scans, wines and the wine catalog.
export const INVENTORY_SQL = `select pg_catalog.jsonb_build_object(
  'objects', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', o.id, 'bucket', o.bucket_id, 'path', o.name,
      'version', o.version, 'updated_at', o.updated_at, 'bytes', (o.metadata->>'size')::bigint)
      order by o.bucket_id collate "C", o.name collate "C"), '[]'::jsonb) from storage.objects o),
  'photos', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('path', p.object_path, 'sha256', p.sha256, 'bytes', p.byte_size)
      order by p.object_path collate "C"), '[]'::jsonb) from public.collection_photos p),
  'invoice_paths', (select coalesce(pg_catalog.jsonb_agg(i.path order by i.path collate "C"), '[]'::jsonb) from (
      select s.raw_image_path as path from public.invoice_scans s where s.raw_image_path <> ''
      union select pg_catalog.jsonb_array_elements_text(case when pg_catalog.jsonb_typeof(s.extra_image_paths) = 'array'
        then s.extra_image_paths else '[]'::jsonb end) from public.invoice_scans s) i where i.path <> ''),
  'wine_image_urls', (select coalesce(pg_catalog.jsonb_agg(w.url), '[]'::jsonb) from (
      select w.hero_image_url as url from public.wines w where w.hero_image_url <> ''
      union select c.image_url from public.xwines_catalog c where c.image_url <> '') w))`;

// The photos that members still have (0205), and deleted ones that an open report holds, with their recorded digests.
export const HAS_MEMBER_PHOTOS_SQL = "select pg_catalog.to_jsonb(pg_catalog.to_regclass('public.member_media') is not null)";
export const MEMBER_PHOTOS_SQL = `select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('path', m.media_id || '.webp',
  'sha256', m.sha256, 'bytes', m.stored_bytes) order by m.media_id), '[]'::jsonb)
  from public.member_media m where m.stored_at is not null and (m.deleted_at is null or member_internal.is_evidence(m.media_id))`;

/**
 * Every stored file that a backup holds, and what must be true of it. `left_out` counts the other files in member-media:
 * of deleted photos that no open report holds, which the app itself removes at any moment, and of uploads that never
 * finished. They stand in `optional`, because a backup from before this rule holds them. Without the table of members' photos, as before 0205, nothing says which files may be left out, so none is.
 */
export function readInventory(serviceFile, snapshot, step = run) {
  const read = (sql) => readJson(serviceFile, snapshot, sql, step);
  const inventory = read(INVENTORY_SQL);
  const recorded = read(HAS_MEMBER_PHOTOS_SQL);
  const memberPhotos = recorded ? read(MEMBER_PHOTOS_SQL) : [];
  const kept = new Set(memberPhotos.map(({ path }) => path));
  const isNeeded = ({ bucket, path }) => !recorded || bucket !== "member-media" || kept.has(path);
  const optional = inventory.objects.filter((object) => !isNeeded(object));
  return { ...inventory, objects: inventory.objects.filter(isNeeded), optional, member_photos: memberPhotos, left_out: optional.length };
}

/** Every storage row as it is now, for a second look after the copy. */
export function readStorageRows(serviceFile, step = run) {
  return readJson(serviceFile, null, INVENTORY_SQL, step).objects;
}

// Each balance must equal the sum of its postings, and its version their count. A
// balance with no posting, or postings with no balance, is a mismatch too.
export const LEDGER_SQL = `with posted as (
  select lot_id, account_id, sum(quantity_delta) as quantity, count(*) as postings from public.stock_postings group by lot_id, account_id)
select pg_catalog.jsonb_build_object('balances', count(*), 'mismatches', count(*) filter (where p.lot_id is null or b.lot_id is null
  or b.quantity is distinct from p.quantity or b.posting_version is distinct from p.postings))
from posted p full join public.stock_balances b on b.lot_id = p.lot_id and b.account_id = p.account_id`;

/** @returns {{ balances: number, mismatches: number }} */
export function readLedger(serviceFile, step = run) {
  return readJson(serviceFile, null, LEDGER_SQL, step);
}

/** @returns {string[]} */
export function ledgerFailures(ledger) {
  if (!Number.isSafeInteger(ledger?.balances) || !Number.isSafeInteger(ledger?.mismatches)) return ["the stock check returned no counts"];
  return ledger.mismatches === 0 ? [] : [`${ledger.mismatches} of ${ledger.balances} stock balances do not equal the sum of their postings`];
}
