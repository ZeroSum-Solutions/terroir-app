import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  EXPECTED_CONFIG_SHA256,
  EXPECTED_MANIFEST_SHA256,
  FRESH_DATABASE,
  REPO_ROOT,
  assertFreshDatabaseEnvironment,
  assertSupabaseCliVersion,
  materializeFreshDatabase,
  materializeValidatedSource,
  parseFreshDatabaseArgs,
  validateFreshDatabaseSource,
} from "./fresh-database-profile.mjs";

const TEST_TMP_ROOT = join(REPO_ROOT, ".tmp");
mkdirSync(TEST_TMP_ROOT, { recursive: true });

const CLEAN_ENV = Object.freeze({ HOME: "/tmp/home", PATH: "/usr/bin:/bin", LANG: "C" });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function manifestFor(configBytes, files) {
  return {
    version: 1,
    profile: FRESH_DATABASE.profile,
    project_id: FRESH_DATABASE.projectId,
    platform: "official-supabase-cli",
    supabase_cli_version: FRESH_DATABASE.supabaseCliVersion,
    postgres_major: FRESH_DATABASE.postgresMajor,
    config_path: "supabase/fresh/config.toml",
    config_sha256: sha256(configBytes),
    migration_source_directory: "supabase/migrations",
    migration_destination_directory: "supabase/migrations",
    migration_count: files.length,
    lean_start_exclusions: [...FRESH_DATABASE.leanStartExclusions],
    seed_enabled: false,
    files,
  };
}

function writeManifest(path, value) {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  writeFileSync(path, bytes);
  return sha256(bytes);
}

function makeFixture() {
  const root = realpathSync(mkdtempSync(join(TEST_TMP_ROOT, "terroir-fresh-profile-")));
  const sourceRoot = join(root, "fresh");
  const migrationsRoot = join(root, "migrations");
  mkdirSync(sourceRoot);
  mkdirSync(migrationsRoot);
  mkdirSync(join(migrationsRoot, "down"));
  const configBytes = Buffer.from('project_id = "fixture"\n');
  writeFileSync(join(sourceRoot, "config.toml"), configBytes);
  const migrationBytes = [Buffer.from("select 1;\n"), Buffer.from("select 2;\n")];
  const names = ["0001_first.sql", "0002_second.sql"];
  const files = names.map((path, index) => {
    writeFileSync(join(migrationsRoot, path), migrationBytes[index]);
    return { path, sha256: sha256(migrationBytes[index]), bytes: migrationBytes[index].length };
  });
  const manifest = manifestFor(configBytes, files);
  const manifestPath = join(sourceRoot, "migration-manifest.json");
  const expectedManifestSha256 = writeManifest(manifestPath, manifest);
  return {
    root,
    sourceRoot,
    migrationsRoot,
    configBytes,
    manifest,
    manifestPath,
    expectedManifestSha256,
    expectedConfigSha256: sha256(configBytes),
  };
}

function validateFixture(fixture, overrides = {}) {
  return validateFreshDatabaseSource({
    env: CLEAN_ENV,
    sourceRoot: fixture.sourceRoot,
    migrationsRoot: fixture.migrationsRoot,
    expectedManifestSha256: fixture.expectedManifestSha256,
    expectedConfigSha256: fixture.expectedConfigSha256,
    ...overrides,
  });
}

test("reviewed fresh source binds the exact config and 125 forward migrations", () => {
  const result = validateFreshDatabaseSource({ env: CLEAN_ENV });
  assert.equal(result.manifest.files.length, 125);
  assert.equal(result.manifest.profile, "fresh-20260908-a2");
  assert.equal(result.manifest.project_id, "terroir-rebuild-fresh-20260908-a2");
  assert.equal(result.manifest.config_sha256, "d2544e7fe2ec41a8f21726d9cc0ec37d3667e0eb18bb19f567f665b32fb17bde");
  assert.equal(result.manifest.config_sha256, EXPECTED_CONFIG_SHA256);
  assert.equal(sha256(result.manifestBytes), EXPECTED_MANIFEST_SHA256);
  assert.equal(result.manifest.seed_enabled, false);
  assert.deepEqual(result.manifest.lean_start_exclusions, [
    "analytics", "edge-runtime", "functions", "imgproxy", "meta", "realtime", "studio", "vector",
  ]);
});

test("0152 temporary authorizer membership is exact and bounded", () => {
  const sql = readFileSync(join(REPO_ROOT, "supabase/migrations/0152_scope_foundation.sql"), "utf8");
  // changed: 0152 now grants and revokes through format(%I, current_user) because
  // affected Supautils builds crash on a CURRENT_USER grantee node; the membership
  // is still granted once, without ADMIN, and revoked as the migration's last act.
  const roleAndGrant = `CREATE ROLE scope_authorizer
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN NOREPLICATION BYPASSRLS;`;
  const grant = `    'GRANT scope_authorizer TO %I WITH SET TRUE, INHERIT TRUE, ADMIN FALSE GRANTED BY %I',
    current_user, current_user
  );
END
$membership$;
CREATE SCHEMA scope_internal AUTHORIZATION scope_authorizer;`;
  const revoke = `DO $membership$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE scope_authorizer FROM %I GRANTED BY %I RESTRICT', current_user, current_user
  );
END
$membership$;`;

  assert.equal(sql.split("GRANT scope_authorizer TO").length - 1, 1);
  assert.equal(sql.includes(roleAndGrant), true);
  assert.equal(sql.includes(grant), true);
  assert.equal(sql.split("REVOKE scope_authorizer FROM").length - 1, 1);
  assert.equal(sql.trimEnd().endsWith(revoke), true);
});

test("A2 identity and ports are fixed literals", () => {
  assert.equal(FRESH_DATABASE.profile, "fresh-20260908-a2");
  assert.equal(FRESH_DATABASE.projectId, "terroir-rebuild-fresh-20260908-a2");
  assert.equal(FRESH_DATABASE.workdir, join(REPO_ROOT, ".tmp/fresh-db-20260908-a2-eof1"));
  assert.equal(FRESH_DATABASE.network, "terroir-rebuild-fresh-20260908-a2-loopback");
  assert.deepEqual(FRESH_DATABASE.ports, [3110, 58420, 58421, 58422, 58423, 58424, 58427, 58428, 58429]);
});

test("profile, CLI version and command shape are exact", () => {
  assert.doesNotThrow(() => assertSupabaseCliVersion("2.109.1"));
  assert.throws(() => assertSupabaseCliVersion("2.110.0"), /REFUSING/);
  assert.deepEqual(
    parseFreshDatabaseArgs(["validate", "--profile", FRESH_DATABASE.profile, "--supabase-version", "2.109.1"]),
    { mode: "validate", profile: FRESH_DATABASE.profile, supabaseVersion: "2.109.1", workdir: undefined },
  );
  assert.throws(
    () => parseFreshDatabaseArgs(["validate", "--profile", "default", "--supabase-version", "2.109.1", "extra"]),
    /REFUSING/,
  );
  assert.throws(() => validateFreshDatabaseSource({ profile: "default", env: CLEAN_ENV }), /unknown fresh database profile/);
  assert.throws(
    () => validateFreshDatabaseSource({ profile: "fresh-20260908-a1", env: CLEAN_ENV }),
    /unknown fresh database profile/,
  );
});

test("target or provider environment values cannot select another database", () => {
  assert.doesNotThrow(() => assertFreshDatabaseEnvironment(CLEAN_ENV));
  for (const key of [
    "PGHOST",
    "DATABASE_URL",
    "LOCAL_SUPABASE_DB_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_PROJECT_ID",
    "SUPABASE_ACCESS_TOKEN",
    "FRESH_DATABASE_PROFILE",
    "DOCKER_HOST",
  ]) {
    assert.throws(() => assertFreshDatabaseEnvironment({ ...CLEAN_ENV, [key]: "sentinel-secret" }), /REFUSING/);
  }
});

test("config and manifest byte drift fail closed", () => {
  const fixture = makeFixture();
  try {
    assert.doesNotThrow(() => validateFixture(fixture));
    writeFileSync(join(fixture.sourceRoot, "config.toml"), Buffer.from('project_id = "changed"\n'));
    assert.throws(() => validateFixture(fixture), /config hash mismatch/);
    writeFileSync(join(fixture.sourceRoot, "config.toml"), fixture.configBytes);
    fixture.manifest.project_id = "foreign-project";
    fixture.expectedManifestSha256 = writeManifest(fixture.manifestPath, fixture.manifest);
    assert.throws(() => validateFixture(fixture), /does not match the reviewed profile/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("path traversal, missing files, extra files and reordered manifest entries fail", () => {
  for (const mutate of [
    (fixture) => { fixture.manifest.files[0].path = "../escape.sql"; },
    (fixture) => { rmSync(join(fixture.migrationsRoot, "0001_first.sql")); },
    (fixture) => { writeFileSync(join(fixture.migrationsRoot, "0003_extra.sql"), "select 3;\n"); },
    (fixture) => { fixture.manifest.files.reverse(); },
  ]) {
    const fixture = makeFixture();
    try {
      mutate(fixture);
      fixture.manifest.migration_count = fixture.manifest.files.length;
      fixture.expectedManifestSha256 = writeManifest(fixture.manifestPath, fixture.manifest);
      assert.throws(() => validateFixture(fixture), /REFUSING/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test("source symlinks, hard links and linked profile directories fail", () => {
  const symlinkedMigration = makeFixture();
  try {
    const outside = join(symlinkedMigration.root, "outside.sql");
    writeFileSync(outside, "select 1;\n");
    rmSync(join(symlinkedMigration.migrationsRoot, "0001_first.sql"));
    symlinkSync(outside, join(symlinkedMigration.migrationsRoot, "0001_first.sql"));
    assert.throws(() => validateFixture(symlinkedMigration), /linked migration source entry/);
  } finally {
    rmSync(symlinkedMigration.root, { recursive: true, force: true });
  }

  const linkedConfig = makeFixture();
  try {
    linkSync(join(linkedConfig.sourceRoot, "config.toml"), join(linkedConfig.root, "config-hardlink"));
    assert.throws(() => validateFixture(linkedConfig), /regular, non-linked file/);
  } finally {
    rmSync(linkedConfig.root, { recursive: true, force: true });
  }

  const linkedDirectory = makeFixture();
  try {
    const alias = join(linkedDirectory.root, "fresh-alias");
    symlinkSync(linkedDirectory.sourceRoot, alias, "dir");
    assert.throws(() => validateFixture(linkedDirectory, { sourceRoot: alias }), /unlinked directory/);
  } finally {
    rmSync(linkedDirectory.root, { recursive: true, force: true });
  }
});

test("unexpected fresh source metadata is rejected", () => {
  const fixture = makeFixture();
  try {
    mkdirSync(join(fixture.sourceRoot, ".temp"));
    writeFileSync(join(fixture.sourceRoot, ".temp", "project-ref"), "foreign-ref\n");
    assert.throws(() => validateFixture(fixture), /unexpected or linked fresh profile source entry/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("materialization excludes support SQL and copies only reviewed bytes", () => {
  const fixture = makeFixture();
  const workdir = join(fixture.root, "workdir");
  try {
    for (const name of ["fixtures", "tests"]) {
      mkdirSync(join(fixture.sourceRoot, name));
      writeFileSync(join(fixture.sourceRoot, name, "support.sql"), "select 'not a migration';\n");
    }
    const validated = validateFixture(fixture);
    const materialized = materializeValidatedSource(validated, fixture.migrationsRoot, workdir);
    assert.deepEqual(readdirSync(materialized).sort(), ["config.toml", "migration-manifest.json", "migrations"]);
    assert.deepEqual(readdirSync(join(materialized, "migrations")).sort(), ["0001_first.sql", "0002_second.sql"]);
    assert.deepEqual(readFileSync(join(materialized, "config.toml")), fixture.configBytes);
    for (const file of fixture.manifest.files) {
      const path = join(materialized, "migrations", file.path);
      const stat = lstatSync(path);
      assert.equal(stat.isFile(), true);
      assert.equal(stat.isSymbolicLink(), false);
      assert.equal(stat.nlink, 1);
      assert.equal(sha256(readFileSync(path)), file.sha256);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("support SQL names reject files and symbolic links", () => {
  for (const name of ["fixtures", "tests"]) {
    for (const linked of [false, true]) {
      const fixture = makeFixture();
      try {
        const path = join(fixture.sourceRoot, name);
        if (linked) symlinkSync(fixture.migrationsRoot, path, "dir");
        else writeFileSync(path, "not a directory\n");
        assert.throws(() => validateFixture(fixture), /unexpected or linked fresh profile source entry/);
      } finally {
        rmSync(fixture.root, { recursive: true, force: true });
      }
    }
  }
});

test("production materialization rejects every workdir except the reviewed absent path", () => {
  const fixtureParent = mkdtempSync(join(TEST_TMP_ROOT, "fresh-db-wrong-"));
  const wrong = join(fixtureParent, "workdir");
  try {
    assert.throws(
      () => materializeFreshDatabase({ workdir: wrong, env: CLEAN_ENV }),
      /exact reviewed workdir/,
    );
    assert.deepEqual(readdirSync(fixtureParent), []);
  } finally {
    rmSync(fixtureParent, { recursive: true, force: true });
  }
});

test("production materialization rejects the historical A1 workdir without changing it", () => {
  const historicalA1Workdir = join(REPO_ROOT, ".tmp/fresh-db-20260908-a1");
  const identity = () => {
    if (!existsSync(historicalA1Workdir)) return null;
    const stat = lstatSync(historicalA1Workdir);
    return { dev: stat.dev, ino: stat.ino, mode: stat.mode, nlink: stat.nlink, size: stat.size, mtimeMs: stat.mtimeMs };
  };
  const before = identity();
  assert.throws(
    () => materializeFreshDatabase({ workdir: historicalA1Workdir, env: CLEAN_ENV }),
    /exact reviewed workdir/,
  );
  assert.deepEqual(identity(), before);
});

test("production materialization rejects the consumed A2 workdir without changing it", () => {
  const consumedA2Workdir = join(REPO_ROOT, ".tmp/fresh-db-20260908-a2");
  const identity = () => {
    if (!existsSync(consumedA2Workdir)) return null;
    const stat = lstatSync(consumedA2Workdir);
    return { dev: stat.dev, ino: stat.ino, mode: stat.mode, nlink: stat.nlink, size: stat.size, mtimeMs: stat.mtimeMs };
  };
  const before = identity();
  assert.throws(
    () => materializeFreshDatabase({ workdir: consumedA2Workdir, env: CLEAN_ENV }),
    /exact reviewed workdir/,
  );
  assert.deepEqual(identity(), before);
});
