// Flags, folders and the publish step for `backup:local` and `backup:verify`.
// A finished backup is one folder holding exactly three files. It is built under a
// `.incomplete-` name and renamed once every byte is on disk, so an interrupted run
// never leaves a folder that looks complete.
import { randomBytes } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const BACKUP_NAME = /^terroir-backup-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
const DATABASE_IMAGE = /^(?:public\.ecr\.aws\/)?supabase\/postgres:17\.[0-9A-Za-z._-]+$/;
// The two kinds age-keygen makes: classic X25519, and (the default since age 1.4) hybrid post-quantum.
const RECIPIENTS = {
  "age-x25519": /^age1[02-9ac-hj-np-z]{58}$/,
  "age-mlkem768-x25519": /^age1pq1[02-9ac-hj-np-z]{1900,2000}$/,
};

/**
 * Reads `--name=/absolute/path` flags and bare `--switch` flags. Everything else is
 * refused by name only, because a rejected value can hold a credential.
 * @param {string[]} argv
 * @param {{ paths: string[], switches?: string[], usage: string }} shape
 * @returns {Record<string, string | boolean>}
 */
export function parseFlags(argv, { paths, switches = [], usage }) {
  const parsed = {};
  for (const arg of argv) {
    const [, name, value] = /^--([a-z-]+)(?:=([^]*))?$/.exec(arg) ?? [];
    if (switches.includes(name) && value === undefined && !(name in parsed)) parsed[name] = true;
    else if (paths.includes(name) && value && isAbsolute(value) && !(name in parsed)) parsed[name] = resolve(value);
    else {
      throw new Error(`REFUSING: ${name ? `--${name}` : "an argument"} is not accepted here. A database address is never an argument, `
        + `and every path is absolute. Usage: ${usage}`);
    }
  }
  const missing = paths.filter((name) => !(name in parsed));
  if (missing.length > 0) throw new Error(`Missing ${missing.map((name) => `--${name}`).join(", ")}. Usage: ${usage}`);
  return parsed;
}

/** The nearest existing folder at or above `path`, with its links resolved. */
function existingAncestor(path) {
  let current = path;
  while (!existsSync(current)) current = dirname(current);
  return realpathSync(current);
}

/** Refuses a path inside any Git checkout or worktree: a backup or a key there could be committed. */
export function assertOutsideRepository(path, label) {
  for (let current = existingAncestor(path); ; current = dirname(current)) {
    if (existsSync(join(current, ".git"))) {
      throw new Error(`REFUSING: ${label} is inside a Git checkout. Keep it in a folder outside every repository.`);
    }
    if (dirname(current) === current) return;
  }
}

function assertPrivate(path, label, kind) {
  const stats = lstatSync(path);
  if (kind === "folder" ? !stats.isDirectory() : !stats.isFile()) {
    throw new Error(`REFUSING: ${label} is not a plain ${kind} (a link is not accepted).`);
  }
  if (stats.uid !== process.getuid()) throw new Error(`REFUSING: ${label} belongs to another user.`);
  if ((stats.mode & 0o077) !== 0) {
    throw new Error(`REFUSING: other users can open ${label}. Run chmod ${kind === "folder" ? "700" : "600"} on it first.`);
  }
}

/**
 * The backup folder: outside every repository and every earlier backup, a real folder,
 * mode 0700. Created when absent.
 */
export function prepareOutputFolder(path) {
  // A new backup inside a finished one would make the finished one unreadable.
  if ([path, existingAncestor(path)].some((place) => place.split(sep).some((part) => BACKUP_NAME.test(part)))) {
    throw new Error("REFUSING: --out is an earlier backup, or is inside one. Give the folder that holds the backups.");
  }
  assertOutsideRepository(path, "the backup folder");
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
  assertPrivate(path, "the backup folder", "folder");
  if ((lstatSync(path).mode & 0o777) !== 0o700) throw new Error("REFUSING: the backup folder must have mode 0700.");
}

/** The private key file for `backup:verify`. Its contents are never read here. */
export function assertIdentityFile(path) {
  if (!existsSync(path)) throw new Error("The identity file does not exist.");
  assertOutsideRepository(path, "the identity file");
  assertPrivate(path, "the identity file", "file");
}

/**
 * The age recipients (public keys) to encrypt to. A file that holds a private key is
 * refused: the machine that makes backups must not be able to open them.
 * @returns {{ recipients: string[], algorithm: string }}
 */
export function readRecipients(path) {
  if (!existsSync(path)) throw new Error("The recipient file does not exist.");
  const text = readFileSync(path, "utf8");
  if (/AGE-(?:SECRET-KEY|PLUGIN)-/i.test(text)) {
    throw new Error("REFUSING: the recipient file holds a private key. Give it only the public age1... line.");
  }
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  if (lines.length === 0) throw new Error("The recipient file holds no age1... recipient.");
  const kinds = lines.map((line) => Object.keys(RECIPIENTS).find((kind) => RECIPIENTS[kind].test(line)));
  if (kinds.includes(undefined)) throw new Error("REFUSING: the recipient file holds a line that is not an age1... recipient.");
  if (new Set(kinds).size !== 1) throw new Error("REFUSING: age cannot mix classic and post-quantum recipients in one file. Use one kind.");
  return { recipients: lines, algorithm: String(kinds[0]) };
}

/**
 * Only Supabase's own PostgreSQL 17 image is ever started for a restore, whatever a manifest
 * says. `backup:local` asks first, so it never makes a backup that `backup:verify` must refuse.
 */
export function restoreImage(manifest) {
  const image = String(manifest.database_image ?? "");
  if (!DATABASE_IMAGE.test(image)) throw new Error("REFUSING: the recorded database image is not a Supabase PostgreSQL 17 image, so it could not be restored.");
  return image;
}

/** @param {Date} now */
export function newBackupName(now, suffix = randomBytes(4).toString("hex")) {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
  return `terroir-backup-${stamp}-${suffix}`;
}

export function artifactPaths(folder, name = basename(folder)) {
  return {
    encryptedFile: join(folder, `${name}.tar.age`),
    manifestFile: join(folder, `${name}.manifest.json`),
    checksumsFile: join(folder, `${name}.sha256`),
  };
}

/** The three files of a finished backup, or a refusal that says what is wrong. */
export function readBackupFolder(folder) {
  const name = basename(folder);
  if (!existsSync(folder) || !lstatSync(folder).isDirectory()) throw new Error("The backup folder does not exist.");
  if (!BACKUP_NAME.test(name)) throw new Error(`REFUSING: ${name} is not a finished backup folder.`);
  const paths = artifactPaths(folder, name);
  const expected = Object.values(paths).map((path) => basename(path)).sort();
  const found = readdirSync(folder).sort();
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    throw new Error(`REFUSING: ${name} must hold exactly ${expected.join(", ")}.`);
  }
  const listed = readFileSync(paths.checksumsFile, "utf8").split("\n").filter(Boolean).map((line) => line.split("  ")[1]).sort();
  const covered = [basename(paths.encryptedFile), basename(paths.manifestFile)].sort();
  if (JSON.stringify(listed) !== JSON.stringify(covered)) {
    throw new Error(`REFUSING: the checksum file of ${name} does not cover the encrypted file and the manifest.`);
  }
  return { name, ...paths };
}

function syncToDisk(path) {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Flushes the staged folder and renames it to its final name. Never replaces anything. */
export function publishBackup(staging, final) {
  if (existsSync(final)) throw new Error(`REFUSING: ${basename(final)} already exists; a backup is never overwritten.`);
  for (const entry of readdirSync(staging)) syncToDisk(join(staging, entry));
  syncToDisk(staging);
  renameSync(staging, final);
  syncToDisk(dirname(final));
}

/** Removes a temporary folder that held decrypted data, or names it so a person can. */
export function removeDecrypted(folder) {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    throw new Error(`${folder} can still hold DECRYPTED data. Remove it by hand (${error.message})`);
  }
}

/**
 * Lets a waiting stop signal be handled. Most steps are synchronous, and node only acts on
 * a signal when its event loop turns.
 */
export function betweenSteps() {
  return new Promise((done) => { setImmediate(done); });
}

/**
 * Runs `work` with a list of undo steps that run once, newest first: when the work
 * ends, when it throws, and when the process exits on a signal. A failed undo step goes to
 * `warn`, because it can leave decrypted data behind; on a signal nothing is left to read
 * what `warn` collected, so it is printed.
 * @param {(undo: (step: () => void) => void) => Promise<any>} work
 */
export async function withCleanup(work, warn = console.error) {
  const steps = [];
  const cleanup = (tell) => {
    while (steps.length > 0) {
      try {
        steps.pop()();
      } catch (error) {
        tell(`Cleanup did not finish: ${error.message}`);
      }
    }
  };
  const onExit = () => cleanup(console.error);
  const signals = [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]];
  const handlers = signals.map(([signal, code]) => [signal, () => process.exit(code)]);
  process.on("exit", onExit);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  try {
    return await work((step) => steps.push(step));
  } finally {
    cleanup(warn);
    process.off("exit", onExit);
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}
