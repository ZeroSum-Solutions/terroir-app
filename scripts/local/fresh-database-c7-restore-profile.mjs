import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_PATH = fileURLToPath(import.meta.url.split("?")[0]);
export const REPO_ROOT = resolve(dirname(MODULE_PATH), "../..");
export const SOURCE_CONFIG = resolve(REPO_ROOT, "supabase/fresh/config.toml");

export const RESTORE_DATABASE = Object.freeze({
  profile: "restore-20260908-c7",
  projectId: "terroir-rebuild-restore-20260908-c7",
  workdir: resolve(REPO_ROOT, ".tmp/fresh-db-restore-20260908-c7"),
  network: "terroir-rebuild-restore-20260908-c7-loopback",
  api: "http://127.0.0.1:58421",
  db: "postgresql://postgres:postgres@127.0.0.1:58422/postgres",
  ports: Object.freeze([3110, 58420, 58421, 58422, 58423, 58424, 58427, 58428, 58429]),
  postgresMajor: 17,
  supabaseCliVersion: "2.109.1",
  leanStartExclusions: Object.freeze([
    "analytics", "edge-runtime", "functions", "imgproxy", "meta", "realtime", "studio", "vector",
  ]),
});

export const SOURCE_CONFIG_SHA256 = "d2544e7fe2ec41a8f21726d9cc0ec37d3667e0eb18bb19f567f665b32fb17bde";
export const RESTORE_CONFIG_SHA256 = "258f941832056e10ee40d9bd5377c05b82929bfa5c7cf8157f8167959ec72ec6";

const SOURCE_PROJECT_LINE = 'project_id = "terroir-rebuild-fresh-20260908-a2"';
const RESTORE_PROJECT_LINE = 'project_id = "terroir-rebuild-restore-20260908-c7"';
const ALLOWED_CLEAN_ENV = new Set([
  "DO_NOT_TRACK", "HOME", "LANG", "LC_CTYPE", "NEXT_TELEMETRY_DISABLED", "PATH",
  "PUPPETEER_SKIP_DOWNLOAD", "PWD", "SHLVL", "TMPDIR", "_", "__CF_USER_TEXT_ENCODING",
]);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function regularSingleLink(path, label) {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new Error(`REFUSING: ${label} must be one regular, non-linked file.`);
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
    throw new Error(`REFUSING: ${label} must be one regular, non-linked file.`);
  }
  return info;
}

function exactDirectory(path, label) {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new Error(`REFUSING: ${label} is unavailable.`);
  }
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(path) !== resolve(path)) {
    throw new Error(`REFUSING: ${label} must be an unlinked directory at its exact path.`);
  }
}

function assertRestoreEnvironment() {
  const env = process.env;
  if (Object.keys(env).some((key) => !ALLOWED_CLEAN_ENV.has(key))) {
    throw new Error("REFUSING: restore materialization requires candidate-env.sh with no target or provider overrides.");
  }
}

export function deriveRestoreConfig(sourceBytes) {
  if (!Buffer.isBuffer(sourceBytes) || sha256(sourceBytes) !== SOURCE_CONFIG_SHA256) {
    throw new Error("REFUSING: A2 source config hash mismatch.");
  }
  const source = sourceBytes.toString("utf8");
  if (
    source.includes("env(") ||
    source.split(SOURCE_PROJECT_LINE).length !== 2 ||
    source.includes(RESTORE_PROJECT_LINE)
  ) {
    throw new Error("REFUSING: A2 source config identity mismatch.");
  }
  const restored = Buffer.from(source.replace(SOURCE_PROJECT_LINE, RESTORE_PROJECT_LINE), "utf8");
  const text = restored.toString("utf8");
  if (
    text.includes(SOURCE_PROJECT_LINE) ||
    !text.includes(RESTORE_PROJECT_LINE) ||
    !text.includes("port = 58421") ||
    !text.includes("port = 58422") ||
    !text.includes("shadow_port = 58420") ||
    !text.includes('site_url = "http://127.0.0.1:3110"') ||
    !text.includes("major_version = 17") ||
    !text.includes("[db.seed]\nenabled = false\nsql_paths = []") ||
    text.includes("583")
  ) {
    throw new Error("REFUSING: derived restore config changed outside the reviewed identity.");
  }
  return restored;
}

function exclusiveWrite(path, bytes) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function materializePlatformOnly(configBytes) {
  const workdir = RESTORE_DATABASE.workdir;
  if (!Buffer.isBuffer(configBytes) || sha256(configBytes) !== RESTORE_CONFIG_SHA256 || existsSync(workdir)) {
    throw new Error("REFUSING: invalid or existing platform-only restore destination.");
  }
  mkdirSync(workdir, { mode: 0o700 });
  const supabaseRoot = resolve(workdir, "supabase");
  mkdirSync(supabaseRoot, { mode: 0o700 });
  exclusiveWrite(resolve(supabaseRoot, "config.toml"), configBytes);
  if (JSON.stringify(readdirSync(workdir).sort()) !== JSON.stringify(["supabase"]) ||
      JSON.stringify(readdirSync(supabaseRoot).sort()) !== JSON.stringify(["config.toml"])) {
    throw new Error("REFUSING: platform-only restore materialization contains extra entries.");
  }
  regularSingleLink(resolve(supabaseRoot, "config.toml"), "materialized restore config");
  return supabaseRoot;
}

function assertRestoreDestination(profile, workdir) {
  if (profile !== RESTORE_DATABASE.profile || resolve(workdir) !== RESTORE_DATABASE.workdir) {
    throw new Error("REFUSING: restore materialization requires the fixed C7 identity.");
  }
  if (relative(REPO_ROOT, resolve(workdir)) !== ".tmp/fresh-db-restore-20260908-c7") {
    throw new Error("REFUSING: restore workdir escapes the repository profile.");
  }
  exactDirectory(resolve(REPO_ROOT, ".tmp"), "repository temporary directory");
  if (existsSync(workdir)) {
    throw new Error("REFUSING: restore workdir already exists; linked or partial metadata is not reusable.");
  }
}

function materializeRestoreDatabase({ profile, workdir, supabaseVersion }) {
  assertRestoreEnvironment();
  if (profile !== RESTORE_DATABASE.profile || supabaseVersion !== RESTORE_DATABASE.supabaseCliVersion) {
    throw new Error("REFUSING: unknown C7 restore profile or CLI version.");
  }
  assertRestoreDestination(profile, workdir);
  regularSingleLink(SOURCE_CONFIG, "A2 source config");
  const configBytes = deriveRestoreConfig(readFileSync(SOURCE_CONFIG));
  if (sha256(configBytes) !== RESTORE_CONFIG_SHA256) {
    throw new Error("REFUSING: derived restore config hash mismatch.");
  }

  materializePlatformOnly(configBytes);
  return Object.freeze({
    profile: RESTORE_DATABASE.profile,
    projectId: RESTORE_DATABASE.projectId,
    workdir: RESTORE_DATABASE.workdir,
    migrationsMaterialized: 0,
    configSha256: sha256(configBytes),
  });
}

export function parseRestoreArgs(argv) {
  if (
    argv.length !== 7 || argv[0] !== "materialize" || argv[1] !== "--profile" ||
    argv[3] !== "--supabase-version" || argv[5] !== "--workdir"
  ) {
    throw new Error("REFUSING: use the exact C7 restore materialization command shape.");
  }
  return { profile: argv[2], supabaseVersion: argv[4], workdir: argv[6] };
}

if (process.argv[1] && realpathSync(process.argv[1]) === MODULE_PATH) {
  try {
    const result = materializeRestoreDatabase(parseRestoreArgs(process.argv.slice(2)));
    console.log(JSON.stringify({ status: "PASS", ...result }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "REFUSING: C7 restore materialization failed.");
    process.exitCode = 1;
  }
}
