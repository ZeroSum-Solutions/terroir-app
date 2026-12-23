// @vitest-environment node
// `backup:local`: what it refuses, what it writes, and what a stopped run leaves behind.
// Every tool but tar is a stand-in (src/test/backup-fixture.ts).
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseBackupArgs, verifyBackupTarget } from "../../../scripts/backup/backup-local.mjs";
import { assertOutsideRepository, publishBackup, readBackupFolder, readRecipients } from "../../../scripts/backup/backup-files.mjs";
import { INVENTORY_SQL, openSnapshot, writeServiceFile } from "../../../scripts/backup/database-reader.mjs";
import { IMAGE, PHOTO, RECIPIENT, backUp, digest, fakeTools, makePlaces, makeWorld, type Places, type World } from "../backup-fixture";
import { runBounded } from "../bounded-child";

let world: World;
let places: Places;
beforeEach(() => { world = makeWorld(); places = makePlaces(); });
afterEach(() => rmSync(places.root, { recursive: true, force: true }));

const outEntries = () => (existsSync(places.out) ? readdirSync(places.out) : []);
const nothingLeft = () => {
  expect(outEntries()).toEqual([]);
  expect(readdirSync(places.temp)).toEqual([]);
};

describe("backup:local target", () => {
  const status = { API_URL: "http://127.0.0.1:58321", DB_URL: "postgresql://postgres:postgres@127.0.0.1:58322/postgres", SERVICE_ROLE_KEY: "k" };
  const reads = {
    status: () => status, networkId: () => "net", owned: () => ({}), confirm: () => "1", readers: () => ({}),
    inspect: () => ({ Config: { Image: IMAGE } }), log: () => undefined,
  } as unknown as NonNullable<Parameters<typeof verifyBackupTarget>[0]>;

  it("accepts the local stack and reports its database image", () => {
    expect(verifyBackupTarget(reads)).toEqual({ serviceKey: "k", databaseImage: IMAGE });
  });

  it("refuses hosted and unknown addresses without repeating them", () => {
    const hosted = "postgresql://postgres:hosted-password@db.example.supabase.co:5432/postgres";
    for (const change of [{ API_URL: "https://example.supabase.co" }, { API_URL: "http://127.0.0.1:54321" }, { DB_URL: hosted },
      { DB_URL: status.DB_URL.replace("58322", "54322") }]) {
      let message = "";
      try { verifyBackupTarget({ ...reads, status: () => ({ ...status, ...change }) }); } catch (error) { message = (error as Error).message; }
      expect(message).toMatch(/^REFUSING/);
      expect(message).not.toContain("hosted-password");
    }
  });

  it("refuses a container or cluster the ownership checks do not recognise", () => {
    const refuse = () => { throw new Error("REFUSING: not this project's container"); };
    expect(() => verifyBackupTarget({ ...reads, owned: refuse })).toThrow(/not this project's container/);
    expect(() => verifyBackupTarget({ ...reads, confirm: refuse })).toThrow(/REFUSING/);
  });

  it("takes no address, and never repeats a refused value", () => {
    const good = [`--recipient-file=${places.recipientFile}`, `--out=${places.out}`];
    expect(parseBackupArgs(good)).toEqual({ recipientFile: places.recipientFile, out: places.out, acceptMissingLegacy: false });
    for (const extra of ["--db-url=postgresql://u:secret@db.example.test/postgres", "postgresql://u:secret@db.example.test", "--out=relative-secret", good[1]]) {
      let message = "";
      try { parseBackupArgs([...good, extra]); } catch (error) { message = (error as Error).message; }
      expect(message, extra).toMatch(/^REFUSING/);
      expect(message).not.toContain("secret");
    }
    expect(() => parseBackupArgs([good[0]])).toThrow(/Missing --out/);
  });

  it("starts no dump when the target is refused, and releases the lock", async () => {
    const result = await backUp(world, places, { verifyTarget: () => { throw new Error("REFUSING: unknown target"); } });
    expect(result.error?.message).toBe("REFUSING: unknown target");
    expect(result.calls).toEqual([]);
    expect(result.locked).toBe(0);
    nothingLeft();
  });

  it("writes a connection file only for a loopback host", () => {
    const file = join(places.root, "service.conf");
    const settings = { port: "58322", user: "u", password: "p" };
    expect(() => writeServiceFile(file, { ...settings, host: "db.example.test" })).toThrow(/non-loopback/);
    writeServiceFile(file, { ...settings, host: "127.0.0.1" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("backup:local output", () => {
  it("writes one private folder with an encrypted file, a manifest and checksums", async () => {
    const { folder, error, log, calls, requests, locked } = await backUp(world, places);
    expect(error).toBeNull();
    const files = readBackupFolder(folder);
    expect(statSync(places.out).mode & 0o777).toBe(0o700);
    expect(outEntries()).toEqual([files.name]);
    for (const file of [files.encryptedFile, files.manifestFile, files.checksumsFile]) expect(statSync(file).mode & 0o777).toBe(0o600);
    const manifest = JSON.parse(readFileSync(files.manifestFile, "utf8"));
    expect(manifest).toMatchObject({
      source: { project_ref: "terroir-rebuild-local", github_run_id: "local" }, dump: { table_data_entries: 3, sha256: digest("dump bytes") },
      database_image: IMAGE, stored_files: { count: 3, accepted_missing: 0 }, encryption: { recipient_sha256: digest(RECIPIENT) },
    });
    // The dump and both evidence children share the exported snapshot; the key stays out of every command and line.
    expect(calls.find(call => call.startsWith("pg_dump --format"))).toContain("--snapshot=00000003-0000001B-1");
    expect(calls.filter(call => call.startsWith("node "))).toEqual(["node collect-database-evidence.mjs", "node assert-dump-coverage.mjs"]);
    expect([...calls, ...log, ...requests.map(({ url }) => url)].join("\n")).not.toContain("service-key-stand-in");
    expect(requests.map(({ url }) => url)).toContain("http://127.0.0.1:58321/storage/v1/object/authenticated/invoice-images/shop/invoice%201.jpg");
    expect(requests.every(({ redirect }) => redirect === "error")).toBe(true);
    expect(readFileSync(files.encryptedFile).includes("photo bytes")).toBe(false);
    expect(readdirSync(places.temp)).toEqual([]);
    expect(locked).toBe(0);
  });

  it("keeps earlier backups byte for byte and never replaces one", async () => {
    const first = await backUp(world, places);
    const before = readFileSync(readBackupFolder(first.folder).encryptedFile);
    const second = await backUp(world, places);
    expect(second.folder).not.toBe(first.folder);
    expect(outEntries()).toHaveLength(2);
    expect(readFileSync(readBackupFolder(first.folder).encryptedFile).equals(before)).toBe(true);
    const staging = join(places.root, "staging");
    mkdirSync(staging);
    expect(() => publishBackup(staging, first.folder)).toThrow(/already exists; a backup is never overwritten/);
  });

  it("refuses a backup folder in a repository, open to others, or behind a link", async () => {
    expect(() => assertOutsideRepository(resolve(process.cwd(), "tmp/new/backups"), "the backup folder")).toThrow(/inside a Git checkout/);
    mkdirSync(places.out);
    chmodSync(places.out, 0o755);
    expect((await backUp(world, places)).error?.message).toMatch(/other users can open the backup folder/);
    chmodSync(places.out, 0o700);
    const link = join(places.root, "link");
    symlinkSync(places.out, link);
    expect((await backUp(world, { ...places, out: link })).error?.message).toMatch(/a link is not accepted/);
    nothingLeft();
  });

  it("refuses a recipient file with a private key or anything but public keys", () => {
    const file = join(places.root, "keys.txt");
    for (const [text, refusal] of [[`${RECIPIENT}\nAGE-SECRET-KEY-1STANDIN\n`, /holds a private key/], ["ssh-ed25519 AAAA\n", /not an age1/], ["# none\n", /holds no age1/],
      [`${RECIPIENT}\nage1pq1${"q".repeat(1952)}\n`, /cannot mix/]] as const) {
      writeFileSync(file, text);
      expect(() => readRecipients(file)).toThrow(refusal);
    }
  });

  it("accepts the post-quantum key age-keygen makes by default, and records which kind was used", async () => {
    writeFileSync(places.recipientFile, `age1pq1${"q".repeat(1952)}\n`);
    const { folder } = await backUp(world, places);
    expect(JSON.parse(readFileSync(readBackupFolder(folder).manifestFile, "utf8")).encryption.algorithm).toBe("age-mlkem768-x25519");
  });
});

describe("backup:local refuses an incomplete source", () => {
  const refusals: Array<[string, (world: World) => void, RegExp]> = [
    ["a table missing from the dump", w => { w.archive.pop(); }, /omitted table data for: supabase_migrations\.schema_migrations/],
    ["a bottle photo with no storage row", w => { w.inventory.objects.shift(); }, /1 bottle photo\(s\) have no stored file/],
    ["a storage row whose file is gone", w => { delete w.contents[`collection-evidence/${PHOTO}`]; }, /missing or unreadable: collection-evidence.*404/],
    ["a photo with one changed byte", w => { w.contents[`collection-evidence/${PHOTO}`] = "photo bytez"; }, /does not match its recorded SHA-256/],
    ["a file shorter than its record", w => { w.contents["wine-images/shop/wine.png"] = "wine"; }, /wrong size: wine-images/],
    ["a file longer than its record", w => { w.contents["wine-images/shop/wine.png"] += "more"; }, /larger than the database says/],
    ["an invoice image that was never stored", w => { w.inventory.invoice_paths.push("shop/lost.jpg"); }, /invoice-images\/shop\/lost\.jpg.*--accept-missing-legacy-images/],
  ];
  it.each(refusals)("%s", async (_name, damage, message) => {
    damage(world);
    const { error, locked } = await backUp(world, places);
    expect(error?.message).toMatch(message);
    expect(locked).toBe(0);
    nothingLeft();
  });

  it("records already lost invoice images only when asked, and never a lost bottle photo", async () => {
    world.inventory.invoice_paths.push("shop/lost.jpg");
    const { folder, log } = await backUp(world, places, {}, true);
    expect(JSON.parse(readFileSync(readBackupFolder(folder).manifestFile, "utf8")).stored_files.accepted_missing).toBe(1);
    expect(log.join("\n")).toMatch(/Recorded 1 invoice or wine image/);
    world.inventory.objects.shift();
    expect((await backUp(world, places, {}, true)).error?.message).toMatch(/bottle photo\(s\) have no stored file/);
  });

  it("a stored file replaced while the copy ran", async () => {
    const tools = fakeTools(world, call => {
      if (call.includes("storage.objects") && !call.includes("set transaction snapshot")) world.inventory.objects[1].version = "v2";
    });
    const { error } = await backUp(world, places, { step: tools.step });
    expect(error?.message).toMatch(/changed while the backup ran.*invoice-images\/shop\/invoice 1\.jpg/);
    nothingLeft();
  });
});

describe("backup:local when it is stopped", () => {
  it.each(["pg_dump --format", "node collect", "node assert", "tar ", "age --encrypt", "pg_restore ", "git "])("a failure at %s leaves nothing", async at => {
    const tools = fakeTools(world, call => { if (call.startsWith(at)) throw new Error("stopped"); });
    const { error, locked } = await backUp(world, places, { step: tools.step });
    expect(error?.message).toBe("stopped");
    expect(locked).toBe(0);
    nothingLeft();
  });

  it("a kill just before the rename leaves only a folder every reader refuses", async () => {
    let seen: string[] = [];
    await backUp(world, places, {
      publish: (staging: string) => {
        seen = outEntries();
        expect(() => readBackupFolder(staging)).toThrow(/is not a finished backup folder/);
        throw new Error("killed");
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^\.incomplete-terroir-backup-/);
    nothingLeft();
  });

  it.each([["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]])("%s runs the cleanup once and exits", (signal, code) => {
    const source = resolve(process.cwd(), "scripts/backup/backup-files.mjs");
    const program = `import { withCleanup } from ${JSON.stringify(source)};
      await withCleanup(async undo => { undo(() => console.log("cleaned")); process.kill(process.pid, "${signal}"); await new Promise(done => setTimeout(done, 5000)); });`;
    const result = runBounded(process.execPath, ["--input-type=module", "-e", program], 30_000);
    expect([result.status, result.stdout]).toEqual([code, "cleaned\n"]);
  });
});

describe("backup:local snapshot session", () => {
  const path = process.env.PATH;
  afterEach(() => { process.env.PATH = path; });
  const fakePsql = (body: string) => {
    writeFileSync(join(places.root, "psql"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    process.env.PATH = `${places.root}:${path}`;
  };

  it("holds the exported snapshot open until it is closed", async () => {
    fakePsql("echo 00000003-0000001B-1\nexec cat > /dev/null");
    const snapshot = await openSnapshot(join(places.root, "service.conf"));
    expect(snapshot.id).toBe("00000003-0000001B-1");
    snapshot.close();
  });

  it("reports a refused session and a malformed snapshot id", async () => {
    fakePsql("echo no access >&2\nexit 2");
    await expect(openSnapshot(join(places.root, "service.conf"))).rejects.toThrow(/snapshot session failed: no access/);
    fakePsql("echo \"x'; drop\"\nexec cat > /dev/null");
    await expect(openSnapshot(join(places.root, "service.conf"))).rejects.toThrow(/malformed snapshot id/);
  });

  it("lists every kind of stored file reference", () => {
    for (const source of ["storage.objects", "public.collection_photos", "raw_image_path", "extra_image_paths", "hero_image_url"]) {
      expect(INVENTORY_SQL).toContain(source);
    }
  });
});
