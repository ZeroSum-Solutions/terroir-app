import {
  closeSync,
  copyFileSync,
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
import { constants as fsConstants } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_PATH = fileURLToPath(import.meta.url.split("?")[0]);
export const REPO_ROOT = resolve(dirname(MODULE_PATH), "../..");
export const SOURCE_ROOT = resolve(REPO_ROOT, "supabase/fresh");
export const MIGRATIONS_ROOT = resolve(REPO_ROOT, "supabase/migrations");

export const FRESH_DATABASE = Object.freeze({
  profile: "fresh-20260908-a2",
  projectId: "terroir-rebuild-fresh-20260908-a2",
  workdir: resolve(REPO_ROOT, ".tmp/fresh-db-20260908-a2-eof1"),
  configPath: "supabase/config.toml",
  network: "terroir-rebuild-fresh-20260908-a2-loopback",
  api: "http://127.0.0.1:58421",
  db: "postgresql://postgres:postgres@127.0.0.1:58422/postgres",
  app: "http://127.0.0.1:3110",
  mailbox: "http://127.0.0.1:58424",
  ports: Object.freeze([3110, 58420, 58421, 58422, 58423, 58424, 58427, 58428, 58429]),
  postgresMajor: 17,
  supabaseCliVersion: "2.109.1",
  leanStartExclusions: Object.freeze([
    "analytics", "edge-runtime", "functions", "imgproxy", "meta", "realtime", "studio", "vector",
  ]),
  leasePath: resolve(REPO_ROOT, ".tmp/candidate-runtime.lock"),
});

export const EXPECTED_CONFIG_SHA256 = "d2544e7fe2ec41a8f21726d9cc0ec37d3667e0eb18bb19f567f665b32fb17bde";
export const EXPECTED_MANIFEST_SHA256 = "22944bd95bce53486da75d2ca4e3c9b9f1bd277057cae85f59048173a2a329bf";

const MANIFEST_KEYS = [
  "config_path",
  "config_sha256",
  "files",
  "lean_start_exclusions",
  "migration_count",
  "migration_destination_directory",
  "migration_source_directory",
  "platform",
  "postgres_major",
  "profile",
  "project_id",
  "seed_enabled",
  "supabase_cli_version",
  "version",
];
const FILE_KEYS = ["bytes", "path", "sha256"];
const ALLOWED_CLEAN_ENV = new Set([
  "DO_NOT_TRACK",
  "HOME",
  "LANG",
  "NEXT_TELEMETRY_DISABLED",
  "PATH",
  "PUPPETEER_SKIP_DOWNLOAD",
  "PWD",
  "SHLVL",
  "TMPDIR",
  "_",
  "__CF_USER_TEXT_ENCODING",
]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`REFUSING: malformed ${label}.`);
  }
  const actual = Object.keys(value).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`REFUSING: unexpected ${label} fields.`);
  }
}

function regularSingleLink(path, label) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    throw new Error(`REFUSING: ${label} must be one regular, non-linked file.`);
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error(`REFUSING: ${label} must be one regular, non-linked file.`);
  }
  return stat;
}

function exactDirectory(path, label) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== resolve(path)) {
    throw new Error(`REFUSING: ${label} must be an unlinked directory at its exact path.`);
  }
}

function assertProfile(profile) {
  if (profile !== FRESH_DATABASE.profile) {
    throw new Error("REFUSING: unknown fresh database profile.");
  }
}

export function assertSupabaseCliVersion(version) {
  if (version !== FRESH_DATABASE.supabaseCliVersion) {
    throw new Error("REFUSING: Supabase CLI version does not match the reviewed fresh profile.");
  }
}

export function assertFreshDatabaseEnvironment(env = process.env) {
  const unexpected = Object.keys(env).filter((key) => !ALLOWED_CLEAN_ENV.has(key));
  if (unexpected.length) {
    throw new Error("REFUSING: fresh database commands require candidate-env.sh with no target or provider overrides.");
  }
}

function parseManifest(bytes) {
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("REFUSING: malformed fresh migration manifest.");
  }
  exactKeys(manifest, MANIFEST_KEYS, "fresh migration manifest");
  if (
    manifest.version !== 1 ||
    manifest.profile !== FRESH_DATABASE.profile ||
    manifest.project_id !== FRESH_DATABASE.projectId ||
    manifest.platform !== "official-supabase-cli" ||
    manifest.supabase_cli_version !== FRESH_DATABASE.supabaseCliVersion ||
    manifest.postgres_major !== FRESH_DATABASE.postgresMajor ||
    manifest.config_path !== "supabase/fresh/config.toml" ||
    manifest.migration_source_directory !== "supabase/migrations" ||
    manifest.migration_destination_directory !== "supabase/migrations" ||
    manifest.seed_enabled !== false ||
    JSON.stringify(manifest.lean_start_exclusions) !== JSON.stringify(FRESH_DATABASE.leanStartExclusions)
  ) {
    throw new Error("REFUSING: fresh migration manifest does not match the reviewed profile.");
  }
  if (!Array.isArray(manifest.files) || manifest.migration_count !== manifest.files.length) {
    throw new Error("REFUSING: fresh migration manifest count mismatch.");
  }
  return manifest;
}

function assertConfig(bytes, manifest) {
  const text = bytes.toString("utf8");
  if (
    sha256(bytes) !== EXPECTED_CONFIG_SHA256 ||
    manifest.config_sha256 !== EXPECTED_CONFIG_SHA256 ||
    text.includes("env(") ||
    !text.includes('project_id = "terroir-rebuild-fresh-20260908-a2"') ||
    !text.includes("port = 58421") ||
    !text.includes("port = 58422") ||
    !text.includes("shadow_port = 58420") ||
    !text.includes('site_url = "http://127.0.0.1:3110"') ||
    !text.includes("major_version = 17") ||
    !text.includes("[db.seed]\nenabled = false\nsql_paths = []")
  ) {
    throw new Error("REFUSING: fresh database config does not match the reviewed source.");
  }
}

function assertSourceInventory(sourceRoot, migrationsRoot) {
  exactDirectory(sourceRoot, "fresh profile source directory");
  exactDirectory(migrationsRoot, "migration source directory");
  const profileEntries = readdirSync(sourceRoot, { withFileTypes: true });
  const profileNames = profileEntries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  if (
    profileNames.length !== 2 ||
    profileNames[0] !== "config.toml" ||
    profileNames[1] !== "migration-manifest.json" ||
    profileEntries.some((entry) =>
      entry.isSymbolicLink() ||
      (!entry.isFile() && (!entry.isDirectory() || !["fixtures", "tests"].includes(entry.name)))
    )
  ) {
    throw new Error("REFUSING: unexpected or linked fresh profile source entry.");
  }

  const migrationEntries = readdirSync(migrationsRoot, { withFileTypes: true });
  for (const entry of migrationEntries) {
    if (entry.isSymbolicLink()) throw new Error("REFUSING: linked migration source entry.");
    if (entry.isDirectory() && entry.name === "down") continue;
    if (!entry.isFile() || !/^\d{4}_[a-z0-9_]+\.sql$/.test(entry.name)) {
      throw new Error("REFUSING: unexpected migration source entry.");
    }
  }
}

/**
 * Validate every executable source byte. Optional paths and expected hashes exist
 * only so node:test can build isolated fixtures; the command-line path supplies none.
 */
export function validateFreshDatabaseSource({
  profile = FRESH_DATABASE.profile,
  supabaseVersion = FRESH_DATABASE.supabaseCliVersion,
  env = process.env,
  sourceRoot = SOURCE_ROOT,
  migrationsRoot = MIGRATIONS_ROOT,
  expectedManifestSha256 = EXPECTED_MANIFEST_SHA256,
  expectedConfigSha256 = EXPECTED_CONFIG_SHA256,
} = {}) {
  assertProfile(profile);
  assertSupabaseCliVersion(supabaseVersion);
  assertFreshDatabaseEnvironment(env);
  assertSourceInventory(sourceRoot, migrationsRoot);

  const configPath = resolve(sourceRoot, "config.toml");
  const manifestPath = resolve(sourceRoot, "migration-manifest.json");
  regularSingleLink(configPath, "fresh database config");
  regularSingleLink(manifestPath, "fresh migration manifest");
  const configBytes = readFileSync(configPath);
  const manifestBytes = readFileSync(manifestPath);
  if (sha256(manifestBytes) !== expectedManifestSha256) {
    throw new Error("REFUSING: fresh migration manifest hash mismatch.");
  }
  const manifest = parseManifest(manifestBytes);
  if (sha256(configBytes) !== expectedConfigSha256 || manifest.config_sha256 !== expectedConfigSha256) {
    throw new Error("REFUSING: fresh database config hash mismatch.");
  }
  if (sourceRoot === SOURCE_ROOT && expectedConfigSha256 === EXPECTED_CONFIG_SHA256) {
    assertConfig(configBytes, manifest);
  }

  const names = [];
  const seen = new Set();
  for (const file of manifest.files) {
    exactKeys(file, FILE_KEYS, "migration manifest file");
    if (
      typeof file.path !== "string" ||
      !/^\d{4}_[a-z0-9_]+\.sql$/.test(file.path) ||
      typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !Number.isSafeInteger(file.bytes) || file.bytes < 1 ||
      seen.has(file.path)
    ) {
      throw new Error("REFUSING: invalid or duplicate migration manifest entry.");
    }
    seen.add(file.path);
    names.push(file.path);
    const path = resolve(migrationsRoot, file.path);
    if (relative(migrationsRoot, path).startsWith("..")) {
      throw new Error("REFUSING: migration path escapes its source directory.");
    }
    const stat = regularSingleLink(path, "migration source");
    const bytes = readFileSync(path);
    if (stat.size !== file.bytes || sha256(bytes) !== file.sha256) {
      throw new Error("REFUSING: migration source bytes do not match the reviewed manifest.");
    }
  }
  const sourceNames = readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  if (JSON.stringify(names) !== JSON.stringify([...names].sort()) || JSON.stringify(names) !== JSON.stringify(sourceNames)) {
    throw new Error("REFUSING: migration manifest is not the exact ordered source inventory.");
  }
  return Object.freeze({ manifest, configBytes, manifestBytes });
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

export function materializeValidatedSource(validated, sourceMigrationsRoot, workdir) {
  mkdirSync(workdir, { mode: 0o700 });
  const destinationRoot = resolve(workdir, "supabase");
  const destinationMigrations = resolve(destinationRoot, "migrations");
  mkdirSync(destinationRoot, { mode: 0o700 });
  mkdirSync(destinationMigrations, { mode: 0o700 });
  exclusiveWrite(resolve(destinationRoot, "config.toml"), validated.configBytes);
  exclusiveWrite(resolve(destinationRoot, "migration-manifest.json"), validated.manifestBytes);
  for (const file of validated.manifest.files) {
    copyFileSync(resolve(sourceMigrationsRoot, file.path), resolve(destinationMigrations, file.path), fsConstants.COPYFILE_EXCL);
  }

  const rootEntries = readdirSync(destinationRoot).sort();
  if (JSON.stringify(rootEntries) !== JSON.stringify(["config.toml", "migration-manifest.json", "migrations"])) {
    throw new Error("REFUSING: materialized profile contains unexpected linked metadata.");
  }
  const materializedNames = readdirSync(destinationMigrations).sort();
  const expectedNames = validated.manifest.files.map((file) => file.path);
  if (JSON.stringify(materializedNames) !== JSON.stringify(expectedNames)) {
    throw new Error("REFUSING: materialized migration inventory changed during copy.");
  }
  for (const file of validated.manifest.files) {
    const path = resolve(destinationMigrations, file.path);
    const stat = regularSingleLink(path, "materialized migration");
    const bytes = readFileSync(path);
    if (stat.size !== file.bytes || sha256(bytes) !== file.sha256) {
      throw new Error("REFUSING: materialized migration bytes changed during copy.");
    }
  }
  return destinationRoot;
}

function assertDestination(profile, workdir) {
  if (profile !== FRESH_DATABASE.profile || resolve(workdir) !== FRESH_DATABASE.workdir) {
    throw new Error("REFUSING: fresh materialization requires the exact reviewed workdir.");
  }
  const relativeWorkdir = relative(REPO_ROOT, resolve(workdir));
  if (relativeWorkdir !== ".tmp/fresh-db-20260908-a2-eof1") {
    throw new Error("REFUSING: fresh workdir escapes the repository profile.");
  }
  const tempRoot = resolve(REPO_ROOT, ".tmp");
  exactDirectory(tempRoot, "repository temporary directory");
  if (existsSync(workdir)) {
    throw new Error("REFUSING: fresh workdir already exists; linked or partial metadata is not reusable.");
  }
}

export function materializeFreshDatabase({
  profile = FRESH_DATABASE.profile,
  workdir = FRESH_DATABASE.workdir,
  supabaseVersion = FRESH_DATABASE.supabaseCliVersion,
  env = process.env,
} = {}) {
  // Refuse a wrong workdir before reading sources, so the refusal names the workdir.
  assertDestination(profile, workdir);
  const validated = validateFreshDatabaseSource({ profile, supabaseVersion, env });
  materializeValidatedSource(validated, MIGRATIONS_ROOT, workdir);
  return Object.freeze({
    profile: FRESH_DATABASE.profile,
    projectId: FRESH_DATABASE.projectId,
    workdir: FRESH_DATABASE.workdir,
    migrationCount: validated.manifest.files.length,
    manifestSha256: EXPECTED_MANIFEST_SHA256,
    configSha256: EXPECTED_CONFIG_SHA256,
  });
}

export function parseFreshDatabaseArgs(argv) {
  const mode = argv[0];
  const expectedLength = mode === "materialize" ? 7 : 5;
  if (
    !["validate", "materialize"].includes(mode) || argv.length !== expectedLength ||
    argv[1] !== "--profile" || argv[3] !== "--supabase-version" ||
    (mode === "materialize" && argv[5] !== "--workdir")
  ) {
    throw new Error("REFUSING: use the exact fresh profile command shape.");
  }
  return { mode, profile: argv[2], supabaseVersion: argv[4], workdir: argv[6] };
}

if (process.argv[1] && realpathSync(process.argv[1]) === MODULE_PATH) {
  try {
    const args = parseFreshDatabaseArgs(process.argv.slice(2));
    const result = args.mode === "materialize"
      ? materializeFreshDatabase(args)
      : validateFreshDatabaseSource(args);
    const safe = args.mode === "materialize" ? result : {
      profile: FRESH_DATABASE.profile,
      projectId: FRESH_DATABASE.projectId,
      workdir: FRESH_DATABASE.workdir,
      migrationCount: result.manifest.files.length,
      manifestSha256: EXPECTED_MANIFEST_SHA256,
      configSha256: EXPECTED_CONFIG_SHA256,
    };
    console.log(JSON.stringify({ status: "PASS", ...safe }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "REFUSING: fresh profile validation failed.");
    process.exitCode = 1;
  }
}
