// @vitest-environment node
// `backup:verify` and the runbooks: a good backup passes with measured times, every kind
// of damage fails, and only the container the command started is ever stopped.
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseVerifyArgs, restoreImage } from "../../../scripts/backup/backup-verify.mjs";
import { readBackupFolder } from "../../../scripts/backup/backup-files.mjs";
import { ledgerFailures } from "../../../scripts/backup/database-reader.mjs";
import { IMAGE, PHOTO, backUp, copyBackup, digest, fakeTools, makePlaces, makeWorld, verify, type Places, type World } from "../backup-fixture";

let world: World;
let places: Places;
let folder: string;
beforeEach(async () => {
  world = makeWorld();
  places = makePlaces();
  const made = await backUp(world, places);
  expect(made.error).toBeNull();
  folder = made.folder;
});
afterEach(() => rmSync(places.root, { recursive: true, force: true }));

describe("backup:verify", () => {
  it("passes an intact backup and records counts and measured times beside it", async () => {
    const before = readdirSync(folder).map(name => digest(readFileSync(join(folder, name), "latin1")));
    const { report, calls, stopped, log } = await verify(world, places, folder);
    expect(report).toMatchObject({
      ok: true, failures: [], migration_version: "0199", table_count: 3, row_count: 6, content_checksums: 3,
      stock_balances: 2, bottle_photos: 1, stored_files: 3, accepted_missing_images: 0,
    });
    for (const key of ["unpack_seconds", "restore_seconds", "compare_seconds", "total_seconds"]) expect(report[key], key).toBeGreaterThan(0);
    const reports = readdirSync(places.out).filter(name => name.endsWith(".json"));
    expect(reports).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(places.out, reports[0]), "utf8"))).toEqual(report);
    expect(statSync(join(places.out, reports[0])).mode & 0o777).toBe(0o600);
    expect(readdirSync(folder).map(name => digest(readFileSync(join(folder, name), "latin1")))).toEqual(before);
    expect(readdirSync(places.temp)).toEqual([]);
    expect(log.at(-1)).toMatch(/^Result: PASS in \d/);

    // One new container, on loopback, and the only one stopped.
    const started = calls.filter(call => call.startsWith("docker run"));
    expect(started).toHaveLength(1);
    expect(started[0]).toMatch(/ -p 127\.0\.0\.1:54999:5432 /);
    expect(started[0].endsWith(IMAGE)).toBe(true);
    const name = /--name (\S+)/.exec(started[0])![1];
    expect(name).toMatch(/^terroir-backup-verify-[0-9a-f]{16}$/);
    expect(stopped).toEqual([name]);
    expect(calls.join("\n")).not.toMatch(/58321|58322|supabase_db_/);
  });

  const restored: Array<[string, (restored: World) => void, RegExp]> = [
    ["a missing table", w => { w.evidence.tables.pop(); }, /table inventory differs for supabase_migrations\.schema_migrations/],
    ["a different row count", w => { w.evidence.tables[1].row_count = 1; }, /row count differs for public\.stock_balances/],
    ["changed table content", w => { w.evidence.largest_non_empty_tables[2].sha256 = digest("x"); }, /content checksum differs for supabase_migrations/],
    ["another migration version", w => { w.evidence.migration_version = "0198"; }, /migration version differs/],
    ["a balance that is not its postings' sum", w => { w.ledger.mismatches = 1; }, /1 of 2 stock balances do not equal the sum/],
    ["a photo row whose digest differs", w => { w.inventory.photos[0].sha256 = digest("other"); }, /does not match its recorded SHA-256 and size: collection-evidence/],
    ["a photo row with no file in the backup", w => { w.inventory.photos.push({ path: "tenant/lost.jpg", sha256: digest("x"), bytes: 1 }); }, /bottle photo is missing: collection-evidence\/tenant\/lost\.jpg/],
    ["a storage row missing after the restore", w => { w.inventory.objects.pop(); }, /not listed in the database: wine-images/],
    ["an image reference with no file", w => { w.inventory.invoice_paths.push("shop/lost.jpg"); }, /referenced image is missing: invoice-images\/shop\/lost\.jpg/],
  ];
  it.each(restored)("fails on %s and still stops its container", async (_name, damage, message) => {
    const other = structuredClone(world);
    damage(other);
    const { report, stopped, log } = await verify(other, places, folder);
    expect(report.ok).toBe(false);
    expect(report.failures.join("\n")).toMatch(message);
    expect(stopped).toHaveLength(1);
    expect(log.at(-1)).toMatch(/^Result: FAIL/);
  });

  it("fails on one changed byte in any file, before a container starts", async () => {
    for (const suffix of [".tar.age", ".manifest.json", ".sha256"]) {
      const damaged = copyBackup(folder, places, `damaged${suffix}`);
      const file = join(damaged, damaged.split("/").at(-1)! + suffix);
      const bytes = readFileSync(file);
      bytes[10] = bytes[10] === 0x30 ? 0x31 : 0x30;
      writeFileSync(file, bytes);
      const { report, calls, stopped } = await verify(world, places, damaged);
      expect(report.failures.join("\n"), suffix).toMatch(/Checksum mismatch/);
      expect(calls).toEqual([]);
      expect(stopped).toEqual([]);
    }
  });

  it("fails on a photo missing from the archive or altered inside it", async () => {
    const { folder: source } = await backUp(world, places);
    for (const [args, message] of [[["rm", "objects/000001"], /stored file is missing: collection-evidence/], [["edit", "objects/000001"], /stored file changed: collection-evidence/]] as const) {
      const tools = fakeTools(world);
      const step: typeof tools.step = (command, list, options) => {
        const output = tools.step(command, list, options);
        if (command === "tar" && list[2] === "-xf") {
          const file = join(list[1], args[1]);
          if (args[0] === "rm") rmSync(file); else writeFileSync(file, "photo bytez");
        }
        return output;
      };
      const { report } = await verify(world, places, copyBackup(source, places, args[0]), { step });
      expect(report.failures.join("\n")).toMatch(message);
    }
  });

  it("refuses an archive with a name it does not write", async () => {
    const tools = fakeTools(world);
    const step: typeof tools.step = (command, args, options) =>
      command === "tar" && args[0] === "-tf" ? "database.dump\n../outside\n" : tools.step(command, args, options);
    const { report, stopped } = await verify(world, places, folder, { step });
    expect(report.failures).toEqual(["REFUSING: the backup holds a file name this command does not write."]);
    expect(stopped).toEqual([]);
    expect(existsSync(join(places.temp, "outside"))).toBe(false);
  });

  it("stops its container when the restore fails, and says so when the stop did not work", async () => {
    const tools = fakeTools(world, call => { if (call.includes("pg_restore")) throw new Error("docker exec failed: restore error"); });
    const { report, stopped } = await verify(world, places, folder, { step: tools.step });
    expect(report).toMatchObject({ ok: false, failures: ["docker exec failed: restore error"] });
    expect(stopped).toHaveLength(1);
    expect(readdirSync(places.temp)).toEqual([]);

    const later = () => new Date("2026-12-22T11:00:00.000Z");
    const running: typeof tools.step = (command, args, options) => args[0] === "ps" ? "0123456789ab\n" : fakeTools(world).step(command, args, options);
    const left = await verify(world, places, folder, { step: running, now: later });
    expect(left.report.ok).toBe(false);
    expect(left.report.failures.join()).toMatch(/still running\. Stop it with: docker stop terroir-backup-verify-/);
  });

  it("refuses an unfinished folder, a shared key file and an unknown database image", async () => {
    expect(() => readBackupFolder(places.temp)).toThrow(/not a finished backup folder/);
    const partial = copyBackup(folder, places, "partial");
    rmSync(readBackupFolder(partial).checksumsFile);
    expect(() => readBackupFolder(partial)).toThrow(/must hold exactly/);
    chmodSync(places.identityFile, 0o644);
    await expect(verify(world, places, folder)).rejects.toThrow(/other users can open the identity file/);
    expect(restoreImage({ database_image: IMAGE })).toBe(IMAGE);
    for (const image of ["postgres:17", "evil.example.test/supabase/postgres:17.1", "supabase/postgres:15.1", "supabase/postgres:17.1 --privileged", undefined]) {
      expect(() => restoreImage({ database_image: image })).toThrow(/Supabase PostgreSQL 17/);
    }
  });

  it("takes only the backup folder and the key file", () => {
    expect(parseVerifyArgs([`--backup=${folder}`, `--identity-file=${places.identityFile}`])).toEqual({ backup: folder, identityFile: places.identityFile });
    expect(() => parseVerifyArgs([`--backup=${folder}`, `--identity-file=${places.identityFile}`, "--target=x"])).toThrow(/--target is not accepted/);
    expect(ledgerFailures({ balances: 0, mismatches: 0 })).toEqual([]);
    expect(ledgerFailures({} as { balances: number; mismatches: number })).toEqual(["the stock check returned no counts"]);
  });

  it("names the photo path only inside the encrypted file and the failures", () => {
    expect(readFileSync(readBackupFolder(folder).manifestFile, "utf8")).not.toContain(PHOTO);
  });
});

describe("backup runbooks", () => {
  const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");
  it("cover both commands and the owner's open decisions, with no hosted id or account", () => {
    const runbook = read("docs/runbooks/backup-restore.md");
    for (const text of ["scripts/backup/backup-local.mjs", "scripts/backup/backup-verify.mjs", "--recipient-file=", "--identity-file=", "scope_authorizer", "Retention", "Off-site"]) {
      expect(runbook, text).toContain(text);
    }
    for (const text of [runbook, read("docs/RESTORE-DRILL.md")]) {
      expect(text).not.toMatch(/supabase\.co\b|[a-z]{20}\b|@[a-z]+\.[a-z]+|\/Users\/|gh run|age_identity/);
    }
  });
});
