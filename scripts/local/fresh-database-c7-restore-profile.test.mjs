import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as restoreProfile from "./fresh-database-c7-restore-profile.mjs";
const {
  REPO_ROOT,
  RESTORE_DATABASE,
  RESTORE_CONFIG_SHA256,
  SOURCE_CONFIG,
  SOURCE_CONFIG_SHA256,
  deriveRestoreConfig,
  parseRestoreArgs,
} = restoreProfile;

const CLEAN_ENV = Object.freeze({ HOME: "/tmp/home", PATH: "/usr/bin:/bin", LANG: "C" });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("fixed restore config changes only the project identity", () => {
  const source = readFileSync(SOURCE_CONFIG);
  const restored = deriveRestoreConfig(source);
  assert.equal(sha256(source), SOURCE_CONFIG_SHA256);
  const expected = source.toString("utf8").replace(
    'project_id = "terroir-rebuild-fresh-20260908-a2"',
    'project_id = "terroir-rebuild-restore-20260908-c7"',
  );
  assert.equal(restored.toString("utf8"), expected);
  assert.equal(sha256(restored), RESTORE_CONFIG_SHA256);
  assert.equal(restored.toString("utf8").includes("583"), false);
});

test("profile, workdir, CLI version, and environment are exact", () => {
  assert.equal(RESTORE_DATABASE.profile, "restore-20260908-c7");
  assert.equal(RESTORE_DATABASE.projectId, "terroir-rebuild-restore-20260908-c7");
  assert.equal(RESTORE_DATABASE.workdir, join(REPO_ROOT, ".tmp/fresh-db-restore-20260908-c7"));
  assert.equal(RESTORE_DATABASE.network, "terroir-rebuild-restore-20260908-c7-loopback");
  assert.deepEqual(RESTORE_DATABASE.ports, [3110, 58420, 58421, 58422, 58423, 58424, 58427, 58428, 58429]);
  assert.throws(() => parseRestoreArgs(["materialize", "--profile", "anything"]), /REFUSING/);
});

test("module exposes no materialization bypass", () => {
  assert.equal("materializePlatformOnly" in restoreProfile, false);
  assert.equal("materializeRestoreDatabase" in restoreProfile, false);
  assert.equal("assertRestoreEnvironment" in restoreProfile, false);
  assert.equal("assertRestoreDestination" in restoreProfile, false);
});

test("production entry rejects alternate destination and dirty actual environment before writing", () => {
  assert.equal(existsSync(RESTORE_DATABASE.workdir), false, "fixed workdir must remain absent during pure source tests");
  const alternate = join(REPO_ROOT, ".tmp/other");
  const fixedArgs = [
    fileURLToPath(new URL("./fresh-database-c7-restore-profile.mjs", import.meta.url)),
    "materialize", "--profile", RESTORE_DATABASE.profile,
    "--supabase-version", RESTORE_DATABASE.supabaseCliVersion,
  ];
  const alternateResult = spawnSync(process.execPath, [...fixedArgs, "--workdir", alternate], {
    env: CLEAN_ENV,
    encoding: "utf8",
  });
  assert.notEqual(alternateResult.status, 0);
  assert.match(alternateResult.stderr, /REFUSING/);
  assert.equal(existsSync(alternate), false);

  const dirtyResult = spawnSync(process.execPath, [...fixedArgs, "--workdir", RESTORE_DATABASE.workdir], {
    env: { ...CLEAN_ENV, DATABASE_URL: "postgres://hosted" },
    encoding: "utf8",
  });
  assert.notEqual(dirtyResult.status, 0);
  assert.match(dirtyResult.stderr, /candidate-env\.sh/);
  assert.equal(existsSync(RESTORE_DATABASE.workdir), false);
});
