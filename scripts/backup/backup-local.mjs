// `pnpm backup:local --recipient-file=<absolute path> --out=<absolute path>`: one encrypted
// backup of the local stack, database and stored files together
// (docs/runbooks/backup-restore.md).
//
// It takes the stack lock and proves the target the way `pnpm verify:phase` does. There
// is no flag for a database address, so it cannot be pointed at another one. The dump,
// the exact row counts and the list of stored files come from one exported snapshot.
// Decrypted data exists only in a private temporary folder that is removed on the way out.
import { chmodSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { acquireStackLock } from "../db/lock.mjs";
import {
  DB_CONTAINER, assertOwnedStack, candidateStatus, inspectContainer, requireNetworkId,
} from "../db/stack.mjs";
import {
  CANDIDATE, REPO_ROOT, assertCandidateApiUrl, assertCandidateConfig, assertCandidateDbUrl, assertCleanProcessEnvironment,
} from "../local/candidate-target.mjs";
import { confirmCluster, stackReaders } from "../local/live-stack.mjs";
import { RESTORE_LONG_STEP_TIMEOUT_MS, run } from "../restore-drill.mjs";
import { parseArchiveTables } from "./assert-dump-coverage.mjs";
import {
  artifactPaths, assertOutsideRepository, betweenSteps, newBackupName, parseFlags, prepareOutputFolder, publishBackup, readRecipients,
  removeDecrypted, restoreImage, withCleanup,
} from "./backup-files.mjs";
import { createBackupManifest } from "./create-manifest.mjs";
import { databaseEnv, openSnapshot, readInventory, readStorageRows, writeServiceFile } from "./database-reader.mjs";
import { fileEvidence, sha256File } from "./file-hash.mjs";
import { changedDuringCopy, copyStoredFiles, missingLegacy, missingPhotos, storedFileFailures } from "./stored-files.mjs";
import { verifyBackupArtifact } from "./verify-artifact.mjs";

export const BACKUP_USAGE = "pnpm backup:local --recipient-file=<absolute path> --out=<absolute path> [--accept-missing-legacy-images]";
const LONG = { timeout: RESTORE_LONG_STEP_TIMEOUT_MS };
const helper = (name) => join(REPO_ROOT, "scripts/backup", name);

/** @param {string[]} argv */
export function parseBackupArgs(argv) {
  const flags = parseFlags(argv, { paths: ["recipient-file", "out"], switches: ["accept-missing-legacy-images"], usage: BACKUP_USAGE });
  return {
    recipientFile: String(flags["recipient-file"]), out: String(flags.out),
    acceptMissingLegacy: flags["accept-missing-legacy-images"] === true,
  };
}

/**
 * Proves the target is this project's local stack: exact addresses, both containers on
 * the loopback network, and one cluster behind the container and the database port.
 * Every read is injectable so the refusals can be tested without a stack.
 */
export function verifyBackupTarget({
  status = candidateStatus, networkId = requireNetworkId, owned = assertOwnedStack, confirm = confirmCluster,
  readers = stackReaders, inspect = inspectContainer, log = console.log,
} = {}) {
  assertCandidateConfig();
  const answer = status();
  assertCandidateApiUrl(answer.API_URL);
  assertCandidateDbUrl(answer.DB_URL);
  const containers = owned(networkId());
  confirm({ log, read: readers({ containers }) });
  return { serviceKey: answer.SERVICE_ROLE_KEY, databaseImage: String(inspect(DB_CONTAINER)?.Config?.Image ?? "") };
}

function toolVersions(step) {
  const dump = step("pg_dump", ["--version"]).trim();
  if (!/^pg_dump \(PostgreSQL\) 17\./.test(dump)) {
    throw new Error(`This backup needs pg_dump 17, the database's own version. Found: ${dump || "nothing"}.`);
  }
  return { dump, age: step("age", ["--version"]).trim() };
}

function assertReferencesStored(inventory, acceptMissingLegacy, log) {
  const photos = missingPhotos(inventory);
  if (photos.length > 0) throw new Error(`${photos.length} photo(s) have no stored file, so no backup was made: ${photos.join(", ")}`);
  const legacy = missingLegacy(inventory);
  if (legacy.length === 0) return [];
  if (!acceptMissingLegacy) {
    throw new Error(`${legacy.length} invoice, wine or catalog image(s) have no stored file, so no backup was made: ${legacy.join(", ")}. `
      + "If those files are already known to be lost, run again with --accept-missing-legacy-images; the backup records each one.");
  }
  log(`Accepted ${legacy.length} invoice, wine or catalog image(s) as already lost. This backup does not hold them: ${legacy.join(", ")}`);
  return legacy;
}

/** Dumps, counts and copies from one snapshot into `folder`. */
async function captureSource({ folder, serviceFile, target, acceptMissingLegacy, deps }) {
  const { step, log } = deps;
  const dumpFile = join(folder, "database.dump");
  const evidenceFile = join(folder, "source-evidence.json");
  const snapshot = await deps.openSnapshot(serviceFile);
  try {
    log("Dumping the database...");
    step("pg_dump", ["--format=custom", `--snapshot=${snapshot.id}`, "--lock-wait-timeout=60s", "--no-password", `--file=${dumpFile}`,
      "--dbname=service=terroir_backup"], { env: databaseEnv(serviceFile), ...LONG });
    await betweenSteps();
    log("Counting every table and hashing its content...");
    step(process.execPath, [helper("collect-database-evidence.mjs")],
      { env: databaseEnv(serviceFile, snapshot.id, { BACKUP_EVIDENCE_FILE: evidenceFile, BACKUP_CHECKSUM_SCOPE: "all" }), ...LONG });
    await betweenSteps();
    step(process.execPath, [helper("assert-dump-coverage.mjs")],
      { env: databaseEnv(serviceFile, snapshot.id, { BACKUP_DUMP_FILE: dumpFile }), ...LONG });
    const inventory = readInventory(serviceFile, snapshot.id, step);
    const accepted = assertReferencesStored(inventory, acceptMissingLegacy, log);
    log(`Copying ${inventory.objects.length} stored file(s)...`);
    if (inventory.left_out > 0) log(`Left out ${inventory.left_out} file(s) of members' photos that never finished, or were deleted and are in no open report.`);
    const entries = await copyStoredFiles({ inventory, folder, serviceKey: target.serviceKey, fetchImpl: deps.fetchImpl });
    const failures = storedFileFailures({ inventory, entries, accepted });
    if (failures.length > 0) throw new Error(`The stored files do not match the database, so no backup was made: ${failures.join("; ")}`);
    const changed = changedDuringCopy(inventory.objects, readStorageRows(serviceFile, step));
    if (changed.length > 0) throw new Error(`Stored files changed while the backup ran. Run it again. Changed: ${changed.join(", ")}`);
    const objectsFile = join(folder, "objects.json");
    writeFileSync(objectsFile, `${JSON.stringify({ format_version: 1, entries, accepted_missing: accepted }, null, 2)}\n`, { mode: 0o600 });
    return { dumpFile, evidenceFile, objectsFile, entries, accepted };
  } finally {
    snapshot.close();
  }
}

function writeManifest({ paths, source, payloadFile, versions, recipients, algorithm, target, step }) {
  const manifest = {
    ...createBackupManifest({
      BACKUP_DUMP_FILE: source.dumpFile, BACKUP_EVIDENCE_FILE: source.evidenceFile, BACKUP_PAYLOAD_FILE: payloadFile,
      BACKUP_ENCRYPTED_FILE: paths.encryptedFile, BACKUP_PROJECT_REF: CANDIDATE.project, BACKUP_AGE_RECIPIENT: recipients.join("\n"),
      BACKUP_TABLE_DATA_ENTRIES: String(parseArchiveTables(step("pg_restore", ["--list", source.dumpFile])).size),
      BACKUP_PG_DUMP_VERSION: versions.dump, BACKUP_AGE_VERSION: versions.age, BACKUP_ENCRYPTION_ALGORITHM: algorithm,
      GITHUB_SHA: step("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"]).trim(), GITHUB_RUN_ID: "local", GITHUB_RUN_ATTEMPT: "1",
    }),
    database_image: target.databaseImage,
    stored_files: {
      count: source.entries.length, bytes: source.entries.reduce((sum, entry) => sum + entry.bytes, 0),
      accepted_missing: source.accepted.length, list: fileEvidence(source.objectsFile),
    },
  };
  writeFileSync(paths.manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  // Last, and only once the other two are whole: a folder without it is never accepted.
  const lines = [paths.encryptedFile, paths.manifestFile].map((file) => `${sha256File(file)}  ${basename(file)}\n`);
  writeFileSync(paths.checksumsFile, lines.join(""), { mode: 0o600, flag: "wx" });
  verifyBackupArtifact({ manifestFile: paths.manifestFile, encryptedFile: paths.encryptedFile });
}

/**
 * Makes one backup and returns its folder. When something could not be cleaned up it throws,
 * so the command exits non-zero; a finished backup is kept and named. `deps` holds every
 * outside effect; the tests replace them, and main() uses the defaults.
 */
export async function runBackup(options, overrides = {}) {
  const deps = {
    step: run, log: console.log, fetchImpl: fetch, openSnapshot, verifyTarget: verifyBackupTarget, publish: publishBackup,
    lock: () => acquireStackLock({ command: "backup:local", worktree: REPO_ROOT }), now: () => new Date(), tempRoot: tmpdir(), ...overrides,
  };
  const { recipients, algorithm } = readRecipients(options.recipientFile);
  prepareOutputFolder(options.out);
  assertOutsideRepository(deps.tempRoot, "the temporary folder");
  const problems = [];
  let written = null;
  try {
    written = await withCleanup((undo) => makeBackup({ options, recipients, algorithm, undo, deps }), (problem) => problems.push(problem));
  } catch (error) {
    throw problems.length > 0 ? new Error([error.message, ...problems].join("\n")) : error;
  }
  if (problems.length > 0) throw new Error([`The backup itself is finished and kept: ${written.final}`, ...problems].join("\n"));
  deps.log(`Backup written: ${written.final}${written.accepted > 0 ? ` (without ${written.accepted} image(s) accepted as already lost)` : ""}`);
  deps.log("It is not proven until pnpm backup:verify has restored it.");
  return written.final;
}

async function makeBackup({ options, recipients, algorithm, undo, deps }) {
  undo(deps.lock());
  const target = deps.verifyTarget({ log: deps.log });
  restoreImage({ database_image: target.databaseImage });
  const versions = toolVersions(deps.step);
  const work = mkdtempSync(join(deps.tempRoot, "terroir-backup-"));
  undo(() => removeDecrypted(work));
  const name = newBackupName(deps.now());
  const staging = join(options.out, `.incomplete-${name}`);
  const final = join(options.out, name);

  const { hostname, port } = new URL(CANDIDATE.db);
  const serviceFile = join(work, "pg_service.conf");
  writeServiceFile(serviceFile, { host: hostname, port, user: "supabase_admin", password: new URL(CANDIDATE.db).password });
  const folder = join(work, "payload");
  mkdirSync(folder, { mode: 0o700 });
  const source = await captureSource({ folder, serviceFile, target, acceptMissingLegacy: options.acceptMissingLegacy, deps });

  deps.log("Encrypting...");
  const payloadFile = join(work, "payload.tar");
  deps.step("tar", ["-C", folder, "-cf", payloadFile, "database.dump", "source-evidence.json", "objects.json", "objects"],
    { env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" }, ...LONG });
  await betweenSteps();
  const recipientsFile = join(work, "recipients.txt");
  writeFileSync(recipientsFile, `${recipients.join("\n")}\n`, { mode: 0o600 });
  mkdirSync(staging, { mode: 0o700 });
  undo(() => rmSync(staging, { recursive: true, force: true }));
  const paths = artifactPaths(staging, name);
  deps.step("age", ["--encrypt", "--recipients-file", recipientsFile, "--output", paths.encryptedFile, payloadFile], LONG);
  await betweenSteps();
  chmodSync(paths.encryptedFile, 0o600);
  writeManifest({ paths, source, payloadFile, versions, recipients, algorithm, target, step: deps.step });
  await betweenSteps();
  deps.publish(staging, final);
  return { final, accepted: source.accepted.length };
}

async function main() {
  assertCleanProcessEnvironment();
  await runBackup(parseBackupArgs(process.argv.slice(2)));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url.split("?")[0])) {
  main().catch((error) => {
    console.error(`backup:local failed. ${error.message}`);
    process.exitCode = 1;
  });
}
