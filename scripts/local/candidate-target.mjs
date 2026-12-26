import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Avoid Vite's asset-URL rewrite when this guard is imported by Vitest.
const MODULE_PATH = fileURLToPath(import.meta.url.split("?")[0]);
export const REPO_ROOT = resolve(dirname(MODULE_PATH), "../..");
export const CANDIDATE = Object.freeze({
  project: "terroir-rebuild-local",
  api: "http://127.0.0.1:58321",
  db: "postgresql://postgres:postgres@127.0.0.1:58322/postgres",
  app: "http://127.0.0.1:3140",
  mailbox: "http://127.0.0.1:58324",
  kong: "supabase_kong_terroir-rebuild-local",
  ports: [3140, 58320, 58321, 58322, 58323, 58324, 58327, 58328, 58329],
});

/**
 * Only the canonical IPv4 address: "localhost" can resolve to ::1, where another
 * process may listen on the same port number.
 * @param {string} raw
 */
export function isCandidateApiUrl(raw) {
  return raw === CANDIDATE.api;
}

/** @param {string} raw */
export function assertCandidateApiUrl(raw) {
  assertCandidateConfig();
  if (!isCandidateApiUrl(raw)) {
    // Never echo a rejected URL: it can contain credentials or query secrets.
    throw new Error("REFUSING: NEXT_PUBLIC_SUPABASE_URL must be the exact candidate API on port 58321.");
  }
}

/** @param {string} raw */
export function assertCandidateDbUrl(raw) {
  assertCandidateConfig();
  const allowed = [CANDIDATE.db, CANDIDATE.db.replace(/^postgresql:/, "postgres:")];
  if (!allowed.includes(raw) || Object.keys(process.env).some((key) => key.startsWith("PG"))) {
    throw new Error("REFUSING: direct SQL requires the exact candidate database on 58322 and no PG* environment overrides.");
  }
}

const EXPECTED_SECURITY_CONFIG = new Map([
  [".project_id", '"terroir-rebuild-local"'],
  ["api.enabled", "true"], ["api.port", "58321"], ["api.tls.enabled", "false"],
  ["db.port", "58322"], ["db.shadow_port", "58320"],
  ["db.pooler.enabled", "false"], ["db.pooler.port", "58329"],
  ["db.migrations.enabled", "true"], ["db.seed.enabled", "false"],
  ["db.network_restrictions.enabled", "false"],
  ["realtime.enabled", "true"],
  ["studio.enabled", "true"], ["studio.port", "58323"],
  ["studio.api_url", '"http://127.0.0.1"'],
  ["local_smtp.enabled", "true"], ["local_smtp.port", "58324"],
  ["storage.enabled", "true"], ["storage.s3_protocol.enabled", "true"],
  ["storage.analytics.enabled", "false"], ["storage.vector.enabled", "true"],
  ["auth.enabled", "true"], ["auth.site_url", '"http://127.0.0.1:3140"'],
  ["auth.additional_redirect_urls", '["https://127.0.0.1:3140", "http://127.0.0.1:3140", "http://localhost:3140", "http://127.0.0.1:3140/**", "http://localhost:3140/**"]'],
  ["auth.enable_refresh_token_rotation", "true"],
  ["auth.enable_signup", "true"], ["auth.enable_anonymous_sign_ins", "false"],
  ["auth.enable_manual_linking", "false"],
  ["auth.email.enable_signup", "true"], ["auth.email.enable_confirmations", "false"],
  ["auth.sms.enable_signup", "false"], ["auth.sms.enable_confirmations", "false"],
  ["auth.sms.twilio.enabled", "false"],
  ["auth.mfa.totp.enroll_enabled", "false"], ["auth.mfa.totp.verify_enabled", "false"],
  ["auth.mfa.phone.enroll_enabled", "false"], ["auth.mfa.phone.verify_enabled", "false"],
  ["auth.external.apple.enabled", "false"], ["auth.external.apple.redirect_uri", '""'],
  ["auth.external.apple.url", '""'],
  ["auth.web3.solana.enabled", "false"],
  ["auth.third_party.firebase.enabled", "false"],
  ["auth.third_party.auth0.enabled", "false"],
  ["auth.third_party.aws_cognito.enabled", "false"],
  ["auth.third_party.clerk.enabled", "false"],
  ["auth.oauth_server.enabled", "false"],
  ["auth.oauth_server.allow_dynamic_registration", "false"],
  ["edge_runtime.enabled", "true"], ["edge_runtime.inspector_port", "58328"],
  ["analytics.enabled", "true"], ["analytics.port", "58327"],
  ["experimental.s3_host", '"env(S3_HOST)"'],
  ["experimental.pgdelta.enabled", "true"],
]);

const DESTINATION_FIELDS = new Set([
  "api_url", "external_url", "host", "redirect_uri", "site_url", "uri", "url",
]);

// SHA-256 of the ordered active section/assignment projection. Comments and blank
// lines are excluded; every active key and value is pinned for review.
const EXPECTED_ACTIVE_CONFIG_SHA256 = "b8014efca975d692ad10ca504f4c6cd6584d00b523eab1c81cf4b1ab8941b79f";

function isSecurityRelevantConfigField(field) {
  return field === "enabled" || field === "port" || field.endsWith("_port") ||
    field.startsWith("enable_") || field.endsWith("_enabled") ||
    field.startsWith("allow_") || field.endsWith("_url") ||
    DESTINATION_FIELDS.has(field);
}

/**
 * A narrow assertion for the active single-line TOML grammar in config.toml.
 * Every active listener, destination and feature toggle must be registered here;
 * new security-relevant fields fail until they receive explicit review.
 */
export function assertCandidateConfig(root = REPO_ROOT) {
  const config = readFileSync(resolve(root, "supabase/config.toml"), "utf8");
  let section = "";
  const found = new Set();
  const active = [];
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const heading = line.match(/^\[([^\]]+)\]$/);
    if (heading) {
      section = heading[1];
      active.push(`[${section}]`);
      continue;
    }
    const field = line.match(/^([a-z_][a-z0-9_]*)\s*=\s*(.+)$/);
    if (!field) throw new Error("REFUSING: unrecognized active candidate configuration syntax.");
    const key = `${section}.${field[1]}`;
    active.push(`${key}=${field[2]}`);
    if (!EXPECTED_SECURITY_CONFIG.has(key)) {
      if (isSecurityRelevantConfigField(field[1])) {
        throw new Error(`REFUSING: unreviewed security-relevant candidate setting at ${key}.`);
      }
      continue;
    }
    if (found.has(key) || field[2] !== EXPECTED_SECURITY_CONFIG.get(key)) {
      throw new Error(`REFUSING: candidate configuration mismatch at ${key}.`);
    }
    found.add(key);
  }
  if (found.size !== EXPECTED_SECURITY_CONFIG.size) {
    const missing = [...EXPECTED_SECURITY_CONFIG.keys()].filter((key) => !found.has(key));
    throw new Error(`REFUSING: candidate configuration incomplete at ${missing.join(", ")}.`);
  }
  const activeHash = createHash("sha256").update(active.join("\n")).digest("hex");
  if (activeHash !== EXPECTED_ACTIVE_CONFIG_SHA256) {
    throw new Error("REFUSING: candidate configuration has unreviewed active settings.");
  }
}

// A folder listed and then removed or replaced before it is read (another process's
// scratch folder) held no dotenv anything can load. Only that case is skipped; a
// missing root and every other error still throw, so the guard fails closed.
function listDirectory(directory, root, readDirectory) {
  try {
    return readDirectory(directory, { withFileTypes: true });
  } catch (error) {
    if (directory !== root && (error?.code === "ENOENT" || error?.code === "ENOTDIR")) return [];
    throw error;
  }
}

// readDirectory exists only so node:test can make a listed folder vanish deterministically.
export function assertNoRuntimeDotenv(root = REPO_ROOT, readDirectory = readdirSync) {
  const pending = [root];
  const ignoredDirectories = new Set([".git", ".next", ".turbo", "coverage", "node_modules", "test-results"]);
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of listDirectory(directory, root, readDirectory)) {
      const isRuntimeDotenv = (entry.name === ".env" || entry.name.startsWith(".env.")) &&
        !entry.name.endsWith(".example");
      if (isRuntimeDotenv) {
        // Check the name before the entry type: loaders can follow a dotenv symlink.
        throw new Error("REFUSING: remove candidate runtime dotenv files before clean execution; do not load legacy credentials.");
      }
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name)) pending.push(resolve(directory, entry.name));
      }
      // Directory symlinks are deliberately not traversed outside the repository.
    }
  }
}

/** Set only by the private demo start path; the wrapper forwards them for no other command. */
export const PRIVATE_DEMO_VARIABLES = ["TERROIR_PRIVATE_DEMO_MODEL", "DEEPSEEK_API_KEY", "TERROIR_DEMO_VENUES", "TERROIR_DEMO_LEDGER"];

export function assertCleanProcessEnvironment({ allowPrivateDemo = false } = {}) {
  assertNoRuntimeDotenv();
  // macOS inserts its text-encoding hint even after env -i.
  const allowed = new Set(["HOME", "PATH", "PWD", "SHLVL", "_", "TMPDIR", "LANG", "__CF_USER_TEXT_ENCODING", "NEXT_TELEMETRY_DISABLED", "DO_NOT_TRACK", "PUPPETEER_SKIP_DOWNLOAD"]);
  // candidate-env.sh forwards CI only as presence ("1"); an unset CI stays unset.
  if (process.env.CI === "1") allowed.add("CI");
  // candidate-env.sh forwards TERROIR_AGENT_MODEL only for the keyless guided demo.
  if (process.env.TERROIR_AGENT_MODEL === "guided-demo") allowed.add("TERROIR_AGENT_MODEL");
  // And the password reset switch only as its exact opt-in value.
  if (process.env.TERROIR_PASSWORD_RESET === "on") allowed.add("TERROIR_PASSWORD_RESET");
  // The private demo variables pass only for the one caller that asks, and only with the exact opt-in.
  if (allowPrivateDemo && process.env.TERROIR_PRIVATE_DEMO_MODEL === "deepseek") for (const name of PRIVATE_DEMO_VARIABLES) allowed.add(name);
  if (Object.keys(process.env).some((key) => !allowed.has(key))) {
    throw new Error("REFUSING: launch through candidate-env.sh with a clean process environment.");
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === MODULE_PATH) {
  try {
    const [mode, value] = process.argv.slice(2);
    assertCandidateConfig();
    if (mode === "api") assertCandidateApiUrl(value ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    else if (mode === "db") assertCandidateDbUrl(value ?? process.env.LOCAL_SUPABASE_DB_URL ?? "");
    else if (mode === "clean") assertNoRuntimeDotenv();
    else if (mode === "api-url") console.log(CANDIDATE.api);
    else if (mode === "db-url") console.log(CANDIDATE.db);
    else if (mode === "kong") console.log(CANDIDATE.kong);
    else if (mode !== "config") throw new Error("REFUSING: unknown candidate guard command.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
