// A made-up database, photo store and set of tools for the backup contracts. Only tar
// and the file system are real: no database, container, network or age is reached.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assertTableCoverage, parseArchiveTables } from "../../scripts/backup/assert-dump-coverage.mjs";
import { runBackup } from "../../scripts/backup/backup-local.mjs";
import { runVerify } from "../../scripts/backup/backup-verify.mjs";
import { run } from "../../scripts/restore-drill.mjs";

export type Options = { env?: Record<string, string>; timeout?: number };
type Table = { schema: string; table: string; row_count: number };
type StoredObject = { id: string; bucket: string; path: string; version: string; updated_at: string; bytes: number | null };

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const RECIPIENT = `age1${"q".repeat(58)}`;
export const IMAGE = "public.ecr.aws/supabase/postgres:17.6.1.143";
export const PHOTO = "tenant/bottle/photo.jpg";
export const MEMBER_PHOTO = "00000000-0000-4000-8000-0000000000aa.webp";
/** It has a storage row, but no member has this photo any more and no report holds it. The app removed its file a moment ago. */
export const DELETED_PHOTO = "00000000-0000-4000-8000-0000000000bb.webp";
export const NOW = new Date("2026-12-22T10:20:30.000Z");

/** One made-up source: what the database says, what storage holds, and the archive listing. */
export function makeWorld() {
  const stored = (bucket: string, path: string, content: string): StoredObject =>
    ({ id: `${bucket}-${path}`, bucket, path, version: "v1", updated_at: "2026-12-01T00:00:00+00:00", bytes: content.length });
  const contents: Record<string, string> = {
    [`collection-evidence/${PHOTO}`]: "photo bytes", "invoice-images/shop/invoice 1.jpg": "invoice bytes", "wine-images/shop/wine.png": "wine bytes",
    [`member-media/${MEMBER_PHOTO}`]: "member bytes",
  };
  const tables: Table[] = [
    { schema: "public", table: "collection_photos", row_count: 1 }, { schema: "public", table: "stock_balances", row_count: 2 },
    { schema: "supabase_migrations", table: "schema_migrations", row_count: 3 },
  ];
  return {
    contents,
    evidence: {
      format_version: 1, migration_version: "0199", included_schemas: ["public", "supabase_migrations"], tables,
      sequences: [], checksum_scope: "all", largest_non_empty_tables: tables.map(entry => ({ ...entry, sha256: digest(entry.table) })),
    },
    archive: tables.map((entry, index) => `${index + 1}; 0 ${index + 1} TABLE DATA ${entry.schema} ${entry.table} postgres`),
    inventory: {
      objects: [
        stored("collection-evidence", PHOTO, "photo bytes"), stored("invoice-images", "shop/invoice 1.jpg", "invoice bytes"),
        stored("member-media", MEMBER_PHOTO, "member bytes"), stored("member-media", DELETED_PHOTO, "going bytes"),
        stored("wine-images", "shop/wine.png", "wine bytes"),
      ],
      photos: [{ path: PHOTO, sha256: digest("photo bytes"), bytes: "photo bytes".length }],
      invoice_paths: ["shop/invoice 1.jpg"],
      wine_image_urls: ["http://127.0.0.1:58321/storage/v1/object/public/wine-images/shop/wine.png?v=2", "https://images.example.test/other.png"],
    },
    // The members' photos whose files must be there (0205). Null in a database from before that migration.
    memberPhotos: [{ path: MEMBER_PHOTO, sha256: digest("member bytes"), bytes: "member bytes".length }] as { path: string; sha256: string; bytes: number }[] | null,
    ledger: { balances: 2, mismatches: 0 },
    // What the throwaway database answers when asked whether it launches scheduled jobs.
    launchesJobs: "off",
  };
}
export type World = ReturnType<typeof makeWorld>;

/** Stand-ins for the command-line tools. `before` sees every call and may throw. */
export function fakeTools(world: World, before: (call: string) => void = () => undefined) {
  const calls: string[] = [];
  const dockerEnvs: Array<Record<string, string>> = [];
  const step = (command: string, args: string[], options: Options = {}): string => {
    const script = command === process.execPath;
    const call = script ? `node ${args[0].split("/").at(-1)}` : `${command} ${args.join(" ")}`;
    calls.push(call);
    before(call);
    const env = options.env ?? {};
    if (command === "docker") dockerEnvs.push(env);
    if (call.includes("cron.launch_active_jobs")) return `reloaded true\n\n${world.launchesJobs}\n`;
    if (command === "tar") return run(command, args, options);
    if (command === "git") return `${"a".repeat(40)}\n`;
    if (command === "pg_restore") return world.archive.join("\n");
    if (command === "pg_dump") {
      if (args[0] === "--version") return "pg_dump (PostgreSQL) 17.12\n";
      writeFileSync(args.find(arg => arg.startsWith("--file="))!.slice(7), "dump bytes");
      return "";
    }
    if (command === "age") {
      if (args[0] === "--version") return "v1.4.0\n";
      const input = readFileSync(args.at(-1)!);
      // Reversible and not readable as the input, which is all these contracts need.
      writeFileSync(args[args.indexOf("--output") + 1], input.map(byte => byte ^ 0x5a));
      return "";
    }
    if (command === "psql") {
      const sql = args.at(-1)!;
      // psql prints t and f for a bare boolean, which is not JSON.
      if (sql.includes("to_regclass('public.member_media')")) return sql.includes("to_jsonb(") ? `${world.memberPhotos !== null}\n` : "t\n";
      if (sql.includes("from public.member_media m where")) {
        if (world.memberPhotos === null) throw new Error('relation "public.member_media" does not exist');
        return JSON.stringify(world.memberPhotos);
      }
      return JSON.stringify(sql.includes("stock_postings") ? world.ledger : world.inventory);
    }
    if (script && call.endsWith("collect-database-evidence.mjs")) writeFileSync(env.BACKUP_EVIDENCE_FILE, JSON.stringify(world.evidence));
    if (script && call.endsWith("assert-dump-coverage.mjs")) {
      const source = world.evidence.tables.map(entry => `${entry.schema}.${entry.table}`);
      assertTableCoverage({ source, archive: parseArchiveTables(world.archive.join("\n")) });
    }
    return "";
  };
  return { step, calls, dockerEnvs };
}

/** Private temporary folders and key files, shaped as the commands require. */
export function makePlaces() {
  const root = mkdtempSync(join(tmpdir(), "terroir-backup-contract-"));
  const places = {
    root, out: join(root, "backups"), temp: join(root, "temp"), recipientFile: join(root, "recipient.txt"), identityFile: join(root, "identity.txt"),
  };
  mkdirSync(places.temp);
  writeFileSync(places.recipientFile, `# public key\n${RECIPIENT}\n`);
  writeFileSync(places.identityFile, "a stand-in, not a key", { mode: 0o600 });
  return places;
}
export type Places = ReturnType<typeof makePlaces>;

/** Storage over HTTP: answers from the world's contents and records what was asked. */
export function fakeStorage(world: World) {
  const requests: Array<{ url: string; redirect?: string }> = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, redirect: init?.redirect });
    const key = decodeURIComponent(url.split("/object/authenticated/")[1] ?? "");
    const content = world.contents[key];
    return content === undefined ? new Response("{}", { status: 404 }) : new Response(content);
  };
  return { fetchImpl: fetchImpl as typeof fetch, requests };
}

export async function backUp(world: World, places: Places, extra: Record<string, unknown> = {}, acceptMissingLegacy = false) {
  const log: string[] = [];
  const tools = fakeTools(world);
  const storage = fakeStorage(world);
  let locked = 0;
  const work = runBackup({ recipientFile: places.recipientFile, out: places.out, acceptMissingLegacy }, {
    step: tools.step, fetchImpl: storage.fetchImpl, log: (line: string) => log.push(line), now: () => NOW, tempRoot: places.temp,
    openSnapshot: async () => ({ id: "00000003-0000001B-1", close: () => undefined }),
    verifyTarget: () => ({ serviceKey: "service-key-stand-in", databaseImage: IMAGE }),
    lock: () => { locked += 1; return () => { locked -= 1; }; }, ...extra,
  });
  const result = await work.then((folder: string) => ({ folder, error: null }), (error: Error) => ({ folder: "", error }));
  return { ...result, log, calls: tools.calls, requests: storage.requests, locked };
}

/** Runs the verify command against the restored side described by `world`. */
export async function verify(world: World, places: Places, folder: string, extra: Record<string, unknown> = {}) {
  const tools = fakeTools(world);
  const stopped: string[] = [];
  const log: string[] = [];
  let ticks = 0;
  const report = await runVerify({ backup: folder, identityFile: places.identityFile }, {
    step: tools.step, log: (line: string) => log.push(line), now: () => NOW, clock: () => (ticks += 1000), tempRoot: places.temp,
    freePort: async () => 54999, waitReady: async () => undefined, printTable: () => undefined,
    stopContainer: (name: string) => stopped.push(name), ...extra,
  });
  return { report: report as Record<string, unknown> & { ok: boolean; failures: string[] }, calls: tools.calls, dockerEnvs: tools.dockerEnvs, stopped, log };
}

/** A copy of a backup folder under the same name, so a test can damage it. */
export function copyBackup(folder: string, places: Places, label: string): string {
  const name = folder.split("/").at(-1)!;
  const target = join(places.root, label, name);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  for (const suffix of [".tar.age", ".manifest.json", ".sha256"]) copyFileSync(join(folder, name + suffix), join(target, name + suffix));
  chmodSync(target, 0o700);
  return target;
}
