// `pnpm backup:verify --backup=<absolute path> --identity-file=<absolute path>`: restores
// one backup into a new throwaway database on this machine and proves it matches what
// was backed up (docs/runbooks/backup-restore.md).
//
// It never connects to the app's stack. It starts one container with a random name on
// 127.0.0.1, and that container is the only one it stops. The backup folder is only
// read; the result goes into a new report file beside it, with the measured times.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import {
  RESTORE_LONG_STEP_TIMEOUT_MS, assertScratchRestoreTarget, getFreePort, prepareScratchDatabase, printComparisonTable,
  restoreDump, run, startScratchContainer, stopScratchContainer, verifyChecksumFile, waitForPostgres,
} from "../restore-drill.mjs";
import {
  assertIdentityFile, assertOutsideRepository, betweenSteps, parseFlags, readBackupFolder, removeDecrypted, restoreImage, withCleanup,
} from "./backup-files.mjs";
import { compareDatabaseEvidence } from "./compare-database-evidence.mjs";
import { databaseEnv, ledgerFailures, readInventory, readLedger, writeServiceFile } from "./database-reader.mjs";
import { fileEvidence } from "./file-hash.mjs";
import { storedFileFailures } from "./stored-files.mjs";
import { verifyBackupArtifact } from "./verify-artifact.mjs";

export const VERIFY_USAGE = "pnpm backup:verify --backup=<absolute path of the backup folder> --identity-file=<absolute path>";
const LONG = { timeout: RESTORE_LONG_STEP_TIMEOUT_MS };
const HOST = "127.0.0.1";
const PAYLOAD_NAME = /^(?:database\.dump|source-evidence\.json|objects\.json|objects\/(?:\d{6,})?)$/;

/** @param {string[]} argv */
export function parseVerifyArgs(argv) {
  const flags = parseFlags(argv, { paths: ["backup", "identity-file"], usage: VERIFY_USAGE });
  return { backup: String(flags.backup), identityFile: String(flags["identity-file"]) };
}

/** Decrypts and unpacks into `folder`; every name and file type is checked before a file is used. */
function openPayload({ paths, manifest, identityFile, work, step }) {
  const payloadFile = join(work, "payload.tar");
  const folder = join(work, "payload");
  step("age", ["--decrypt", "--identity", identityFile, "--output", payloadFile, paths.encryptedFile], LONG);
  verifyBackupArtifact({ manifestFile: paths.manifestFile, encryptedFile: paths.encryptedFile, payloadFile });
  const listing = { maxBuffer: 256 * 1024 * 1024, ...LONG };
  const names = step("tar", ["-tf", payloadFile], listing).split("\n").filter(Boolean);
  if (!names.every((name) => PAYLOAD_NAME.test(name)) || new Set(names).size !== names.length) {
    throw new Error("REFUSING: the backup holds a file name this command does not write.");
  }
  // The long listing starts with the type: "-" is a file and "d" a folder. A link could lead out of this folder.
  if (!step("tar", ["-tvf", payloadFile], listing).split("\n").filter(Boolean).every((line) => /^[-d]/.test(line))) {
    throw new Error("REFUSING: the backup holds something other than plain files.");
  }
  mkdirSync(folder, { mode: 0o700 });
  step("tar", ["-C", folder, "-xf", payloadFile], LONG);
  const files = ["database.dump", "source-evidence.json", "objects.json"].map((name) => join(folder, name));
  const objects = readdirSync(join(folder, "objects"));
  for (const file of [...files, ...objects.map((name) => join(folder, "objects", name))]) {
    if (!lstatSync(file).isFile()) throw new Error("REFUSING: the backup holds something other than plain files.");
  }
  const [dumpFile, evidenceFile, objectsFile] = files;
  verifyBackupArtifact({ manifestFile: paths.manifestFile, encryptedFile: paths.encryptedFile, dumpFile, evidenceFile });
  const list = fileEvidence(objectsFile);
  if (list.sha256 !== manifest.stored_files?.list?.sha256) throw new Error("The list of stored files does not match the manifest.");
  return { folder, dumpFile, evidenceFile, objects, listed: JSON.parse(readFileSync(objectsFile, "utf8")) };
}

/** Hashes every unpacked file again and compares it with the list written at backup time. */
function unpackedFileFailures({ folder, objects, listed }) {
  const failures = [];
  const expected = new Set(listed.entries.map(({ file }) => file));
  for (const name of objects) if (!expected.has(`objects/${name}`)) failures.push(`unlisted file in the backup: objects/${name}`);
  const entries = listed.entries.filter((entry) => objects.includes(String(entry.file).replace("objects/", ""))).map((entry) => {
    const actual = fileEvidence(join(folder, entry.file));
    if (actual.sha256 !== entry.sha256 || actual.bytes !== entry.bytes) failures.push(`stored file changed: ${entry.bucket}/${entry.path}`);
    return { ...entry, ...actual };
  });
  return { failures, entries };
}

/** Starts the throwaway database and restores the dump into it. */
async function restoreDatabase({ image, dumpFile, serviceFile, undo, deps }) {
  const { step } = deps;
  assertScratchRestoreTarget(HOST);
  const port = await deps.freePort();
  const password = randomBytes(24).toString("hex");
  // The name is random, so stopping by name can only reach the container started here,
  // also when `docker run` itself was cut off after it created one.
  const containerName = `terroir-backup-verify-${randomBytes(8).toString("hex")}`;
  undo(() => {
    deps.stopContainer(containerName);
    if (step("docker", ["ps", "--quiet", "--filter", `name=^/${containerName}$`]).trim()) {
      throw new Error(`the throwaway database is still running. Stop it with: docker stop ${containerName}`);
    }
  });
  startScratchContainer({ containerName, password, port, dockerImage: image }, step);
  await deps.waitReady(containerName);
  prepareScratchDatabase({ containerName, password }, step);
  await betweenSteps();
  // Only this private folder's owner can reach the file; the container's user must read it.
  chmodSync(dumpFile, 0o644);
  step("docker", ["cp", dumpFile, `${containerName}:/tmp/restore.dump`], LONG);
  await betweenSteps();
  restoreDump({ containerName, password }, step);
  await betweenSteps();
  writeServiceFile(serviceFile, { host: HOST, port, user: "supabase_admin", password });
}

/** Every comparison between the restored database, the unpacked files and the backup's own record. */
async function checkRestored({ payload, serviceFile, work, deps }) {
  const restoredFile = join(work, "restored-evidence.json");
  deps.step(process.execPath, [join(REPO_ROOT, "scripts/backup/collect-database-evidence.mjs")],
    { env: databaseEnv(serviceFile, null, { BACKUP_EVIDENCE_FILE: restoredFile, BACKUP_CHECKSUM_SCOPE: "all" }), ...LONG });
  await betweenSteps();
  const source = JSON.parse(readFileSync(payload.evidenceFile, "utf8"));
  const restored = JSON.parse(readFileSync(restoredFile, "utf8"));
  if (source.checksum_scope !== "all") throw new Error("The backup did not record a checksum for every table.");
  const database = compareDatabaseEvidence(source, restored);
  deps.printTable(source, restored);
  const ledger = readLedger(serviceFile, deps.step);
  const inventory = readInventory(serviceFile, null, deps.step);
  const unpacked = unpackedFileFailures(payload);
  return {
    failures: [
      ...database.failures, ...ledgerFailures(ledger), ...unpacked.failures,
      ...storedFileFailures({ inventory, entries: unpacked.entries, accepted: payload.listed.accepted_missing }),
    ],
    migration_version: database.migration_version, table_count: database.table_count,
    row_count: restored.tables.reduce((sum, { row_count: rows }) => sum + rows, 0),
    content_checksums: database.checked_content_checksums, sequence_count: database.sequence_count,
    stock_balances: ledger.balances, bottle_photos: inventory.photos.length, member_photos: inventory.member_photos.length,
    stored_files: unpacked.entries.length, left_out_files: inventory.left_out, accepted_missing_images: payload.listed.accepted_missing.length,
  };
}

/** Verifies one backup and returns the report. A failed check is a report with ok: false. */
export async function runVerify(options, overrides = {}) {
  const deps = {
    step: run, log: console.log, freePort: getFreePort, waitReady: waitForPostgres,
    stopContainer: stopScratchContainer, printTable: printComparisonTable, clock: () => performance.now(), now: () => new Date(),
    tempRoot: tmpdir(), ...overrides,
  };
  const paths = readBackupFolder(options.backup);
  assertIdentityFile(options.identityFile);
  assertOutsideRepository(deps.tempRoot, "the temporary folder");
  assertOutsideRepository(dirname(options.backup), "the folder that holds the backup");
  const startedAt = deps.now();
  const started = deps.clock();
  const secondsSince = (from) => Math.round((deps.clock() - from) / 100) / 10;
  const report = { format_version: 1, backup: paths.name, started_at: startedAt.toISOString(), ok: false, failures: [] };
  try {
    await withCleanup(async (undo) => {
      deps.log("Checking the encrypted file...");
      verifyChecksumFile(paths.checksumsFile);
      const manifest = verifyBackupArtifact({ manifestFile: paths.manifestFile, encryptedFile: paths.encryptedFile });
      const image = restoreImage(manifest);
      const work = mkdtempSync(join(deps.tempRoot, "terroir-backup-verify-"));
      undo(() => removeDecrypted(work));
      deps.log("Decrypting and unpacking...");
      const payload = openPayload({ paths, manifest, identityFile: options.identityFile, work, step: deps.step });
      report.unpack_seconds = secondsSince(started);
      await betweenSteps();
      deps.log("Restoring into a throwaway database...");
      const restoring = deps.clock();
      const serviceFile = join(work, "pg_service.conf");
      await restoreDatabase({ image, dumpFile: payload.dumpFile, serviceFile, undo, deps });
      report.restore_seconds = secondsSince(restoring);
      deps.log("Comparing the restored data with the backup...");
      const comparing = deps.clock();
      Object.assign(report, await checkRestored({ payload, serviceFile, work, deps }));
      report.compare_seconds = secondsSince(comparing);
      await betweenSteps();
    }, (problem) => report.failures.push(problem));
  } catch (error) {
    report.failures.push(error.message);
  }
  report.total_seconds = secondsSince(started);
  report.ok = report.failures.length === 0;
  const stamp = startedAt.toISOString().replace(/[-:.]/g, "");
  const reportFile = join(dirname(options.backup), `${paths.name}.verify-${stamp}.json`);
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  for (const failure of report.failures) deps.log(` - ${failure}`);
  const lost = report.accepted_missing_images > 0 ? `, without ${report.accepted_missing_images} image(s) accepted as already lost,` : "";
  deps.log(`Result: ${report.ok ? "PASS" : "FAIL"}${lost} in ${report.total_seconds} seconds. Report: ${reportFile}`);
  return report;
}

async function main() {
  assertCleanProcessEnvironment();
  const report = await runVerify(parseVerifyArgs(process.argv.slice(2)));
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url.split("?")[0])) {
  main().catch((error) => {
    console.error(`backup:verify failed. ${error.message}`);
    process.exitCode = 1;
  });
}
