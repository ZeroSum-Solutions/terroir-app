import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { CANDIDATE, REPO_ROOT, assertCandidateApiUrl, assertCandidateDbUrl, assertCandidateConfig, assertNoRuntimeDotenv } from "./candidate-target.mjs";

test("candidate config matches the reserved project and every port", () => assertCandidateConfig());
test("accepts candidate API and SQL destinations", () => {
  assertCandidateApiUrl(CANDIDATE.api);
  for (const url of [CANDIDATE.db, "postgres://postgres:postgres@127.0.0.1:58322/postgres"]) assertCandidateDbUrl(url);
});
test("rejects wrong local, hosted and disguised API targets without echoing input", () => {
  for (const url of ["", "http://127.0.0.1:57321", "http://localhost:54321", "http://localhost:58321", "http://[::1]:58321", "https://127.0.0.1:58321", `${CANDIDATE.api}/rest/v1`, `${CANDIDATE.api}?token=secret`, "http://user:secret@127.0.0.1:58321", "https://new.supabase.co"]) {
    assert.throws(() => assertCandidateApiUrl(url), /REFUSING/);
  }
  try { assertCandidateApiUrl("https://user:sentinel-secret@remote.invalid"); }
  catch (error) { assert.doesNotMatch(error.message, /sentinel-secret/); }
});
test("candidate API cannot bless SQL to the old database or a libpq override", () => {
  assertCandidateApiUrl(CANDIDATE.api);
  for (const url of [CANDIDATE.db.replace("58322", "57322"), `${CANDIDATE.db}?host=remote.invalid`, `${CANDIDATE.db}?hostaddr=10.0.0.1`, `${CANDIDATE.db}#fragment`, "host=127.0.0.1 port=58322", CANDIDATE.db.replace("/postgres", "/foreign"), CANDIDATE.db.replace("127.0.0.1", "localhost"), CANDIDATE.db.replace("127.0.0.1", "[::1]")]) {
    assert.throws(() => assertCandidateDbUrl(url), /REFUSING/);
  }
  const probe = spawnSync(process.execPath, ["scripts/local/candidate-target.mjs", "db", CANDIDATE.db], { cwd: REPO_ROOT, env: { ...process.env, PGHOSTADDR: "10.0.0.1" }, encoding: "utf8" });
  assert.equal(probe.status, 1);
});
test("candidate listeners, destinations and feature toggles fail closed", () => {
  const root = mkdtempSync(join(tmpdir(), "terroir-guard-"));
  try {
    mkdirSync(join(root, "supabase"));
    const source = readFileSync(join(REPO_ROOT, "supabase/config.toml"), "utf8");
    const redirectLine = source.match(/^additional_redirect_urls = .*$/m)[0];
    const configs = [
      "",
      source.replace("terroir-rebuild-local", "terroir-vw-local"),
      source.replace("port = 58322", "port = 57322"),
      source.replace("port = 58321", "port = 58321\nport = 58321"),
      source.replace("inspector_port = 58328", "inspector_port = 57083"),
      source.replace("[db.seed]\n# If enabled, seeds the database after migrations during a db reset.\nenabled = false", "[db.seed]\n# If enabled, seeds the database after migrations during a db reset.\nenabled = true"),
      source.replace("[api]\nenabled = true", "[api]\nenabled = false"),
      source.replace(redirectLine, 'additional_redirect_urls = ["https://hosted.invalid/**"]'),
      source.replace(redirectLine, `${redirectLine}\n${redirectLine}`),
      source.replace("[local_smtp]\nenabled = true", "[local_smtp]\nenabled = true\nsmtp_port = 57325"),
      source.replace("[local_smtp]\nenabled = true", "[local_smtp]\nenabled = true\npop3_port = 57326"),
      source.replace("[auth.external.apple]\nenabled = false", "[auth.external.apple]\nenabled = true"),
      `${source}\n[auth.external.google]\nenabled = false\n`,
      `${source}\n[auth.email.smtp]\nenabled = true\nhost = "smtp.hosted.invalid"\nport = 587\n`,
      `${source}\n[auth.hook.before_user_created]\nenabled = true\nuri = "https://hook.hosted.invalid"\n`,
      source.replace("[auth]\nenabled = true", "[auth]\nenabled = true\nexternal_url = \"https://auth.hosted.invalid\""),
      source.replace("max_rows = 1000", "max_rows = 1000\nauto_expose_new_tables = true"),
      source.replace('schemas = ["public", "graphql_public"]', 'schemas = ["public", "graphql_public", "private"]'),
      source.replace('extra_search_path = ["public", "extensions"]', 'extra_search_path = ["public", "extensions", "private"]'),
      source.replace("secure_password_change = true", "secure_password_change = false"),
      source.replace("minimum_password_length = 8", "minimum_password_length = 6"),
      source.replace("enable_signup = false\n# Allow/disallow anonymous", "enable_signup = true\n# Allow/disallow anonymous"),
      source.replace("skip_nonce_check = false", "skip_nonce_check = true"),
      `${source}\n[functions.unreviewed]\nverify_jwt = false\n`,
    ];
    for (const config of configs) {
      writeFileSync(join(root, "supabase/config.toml"), config);
      assert.throws(() => assertCandidateConfig(root), /REFUSING/);
    }
    writeFileSync(join(root, "supabase/config.toml"), configs.at(-1));
    try { assertCandidateConfig(root); }
    catch (error) { assert.doesNotMatch(error.message, /hosted\.invalid/); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("runtime dotenv files cannot restore provider credentials from nested project paths", () => {
  const root = mkdtempSync(join(tmpdir(), "terroir-dotenv-"));
  const outside = mkdtempSync(join(tmpdir(), "terroir-dotenv-outside-"));
  try {
    writeFileSync(join(root, ".env.local.example"), "KEY=\n");
    mkdirSync(join(root, "supabase", "functions"), { recursive: true });
    writeFileSync(join(root, "supabase", ".env.example"), "KEY=\n");
    assertNoRuntimeDotenv(root);
    for (const path of [
      join(root, ".env"),
      join(root, ".env.local"),
      join(root, "supabase", ".env.production"),
      join(root, "supabase", "functions", ".env.test.local"),
    ]) {
      writeFileSync(path, "KEY=sentinel\n");
      assert.throws(() => assertNoRuntimeDotenv(root), /REFUSING/);
      rmSync(path);
    }
    const externalFile = join(outside, "runtime-values");
    writeFileSync(externalFile, "KEY=sentinel\n");
    symlinkSync(externalFile, join(root, ".env.local"));
    assert.throws(
      () => assertNoRuntimeDotenv(root),
      (error) => /REFUSING/.test(error.message) && !error.message.includes(outside),
    );
    rmSync(join(root, ".env.local"));

    writeFileSync(join(outside, ".env.local"), "KEY=sentinel\n");
    symlinkSync(outside, join(root, "linked-directory"), "dir");
    assertNoRuntimeDotenv(root); // Arbitrary directory symlinks are not traversed.
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

// Another test's scratch folder can be listed and then removed before the walk reads it.
// The injected reader replays that race deterministically and records every read.
function vanishingReader(root, vanished, error) {
  const reads = [];
  const reader = (directory, options) => {
    reads.push(directory);
    if (directory === vanished) {
      if (error) throw error;
      rmSync(vanished, { recursive: true, force: true });
    }
    // Sorted so the LIFO walk reads the later name first on every file system.
    const entries = readdirSync(directory, options).sort((a, b) => a.name.localeCompare(b.name));
    if (directory === root && !error) rmSync(vanished, { recursive: true, force: true });
    return entries;
  };
  return { reader, reads };
}
const fsError = (code) => Object.assign(new Error(`${code}: synthetic`), { code });

test("dotenv walk skips a folder that vanishes or becomes a file after it is listed", () => {
  const root = mkdtempSync(join(tmpdir(), "terroir-dotenv-vanish-"));
  try {
    const vanished = join(root, "zz-scratch");
    mkdirSync(join(vanished, "nested"), { recursive: true });
    mkdirSync(join(root, "kept"));
    const removed = vanishingReader(root, vanished);
    assertNoRuntimeDotenv(root, removed.reader);
    assert.ok(removed.reads.includes(vanished), "the listed folder was read after it was removed");
    assert.ok(removed.reads.includes(join(root, "kept")));

    mkdirSync(vanished);
    const replaced = vanishingReader(root, vanished, fsError("ENOTDIR"));
    assertNoRuntimeDotenv(root, replaced.reader);
    assert.ok(replaced.reads.includes(vanished));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("dotenv walk still fails closed for a missing root, other read errors and a sibling dotenv", () => {
  const root = mkdtempSync(join(tmpdir(), "terroir-dotenv-closed-"));
  try {
    const missing = join(root, "never-created");
    const absentRoot = vanishingReader(missing, null);
    assert.throws(() => assertNoRuntimeDotenv(missing, absentRoot.reader), (error) => error.code === "ENOENT");
    assert.deepEqual(absentRoot.reads, [missing]);
    const goneRoot = vanishingReader(root, root, fsError("ENOENT"));
    assert.throws(() => assertNoRuntimeDotenv(root, goneRoot.reader), (error) => error.message === "ENOENT: synthetic");

    const locked = join(root, "zz-locked");
    mkdirSync(locked);
    const denied = fsError("EACCES");
    const deniedRead = vanishingReader(root, locked, denied);
    assert.throws(() => assertNoRuntimeDotenv(root, deniedRead.reader), (error) => error === denied);
    assert.ok(deniedRead.reads.includes(locked));
    const ioError = fsError("EIO");
    assert.throws(() => assertNoRuntimeDotenv(root, vanishingReader(root, locked, ioError).reader), (error) => error === ioError);
    rmSync(locked, { recursive: true });

    // The vanished folder sorts last, so the LIFO walk reads it before the sibling.
    const vanished = join(root, "zz-scratch");
    mkdirSync(vanished);
    mkdirSync(join(root, "aa-sibling"));
    writeFileSync(join(root, "aa-sibling", ".env.local"), "KEY=sentinel\n");
    const sibling = vanishingReader(root, vanished);
    assert.throws(() => assertNoRuntimeDotenv(root, sibling.reader), /REFUSING/);
    assert.deepEqual(sibling.reads, [root, vanished, join(root, "aa-sibling")]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("clean command environment retains only CI presence and excludes provider credentials", () => {
  const withoutCi = { ...process.env, SUPABASE_ACCESS_TOKEN: "synthetic-sentinel" };
  delete withoutCi.CI;
  for (const [env, expectedCi] of [[withoutCi, undefined], [{ ...withoutCi, CI: "true" }, "1"]]) {
    const probe = spawnSync("bash", ["scripts/local/candidate-env.sh", process.execPath, "-e",
      'console.log(JSON.stringify({ci:process.env.CI,hasProvider:Boolean(process.env.SUPABASE_ACCESS_TOKEN)}))'],
      { cwd: REPO_ROOT, env, encoding: "utf8", timeout: 10_000 });
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout), expectedCi === undefined ? { hasProvider: false } : { ci: expectedCi, hasProvider: false });
  }
});

test("assertCleanProcessEnvironment accepts CI only as presence value 1", () => {
  const run = (ci) => {
    const env = { HOME: process.env.HOME, PATH: process.env.PATH };
    if (ci !== undefined) env.CI = ci;
    return spawnSync(process.execPath, ["-e",
      'import("./scripts/local/candidate-target.mjs").then((m) => m.assertCleanProcessEnvironment())'],
      { cwd: REPO_ROOT, env, encoding: "utf8", timeout: 10_000 }).status;
  };
  assert.equal(run(undefined), 0);
  assert.equal(run("1"), 0);
  assert.equal(run("true"), 1);
});

test("the lane fakes switch passes only as \"on\", only to the development server, and never in CI", () => {
  const base = { HOME: process.env.HOME, PATH: process.env.PATH };
  const guard = (env, options = "") => spawnSync(process.execPath, ["-e",
    `import("./scripts/local/candidate-target.mjs").then((m) => m.assertCleanProcessEnvironment(${options}))`],
    { cwd: REPO_ROOT, env: { ...base, ...env }, encoding: "utf8", timeout: 10_000 }).status;
  assert.equal(guard({ TERROIR_PILOT_FAKES: "on" }, "{ pilotFakes: true }"), 0);
  assert.equal(guard({ TERROIR_PILOT_FAKES: "on" }), 1);
  assert.equal(guard({ TERROIR_PILOT_FAKES: "on", CI: "1" }, "{ pilotFakes: true }"), 1);
  for (const value of ["1", "true", "ON", "on "]) assert.equal(guard({ TERROIR_PILOT_FAKES: value }, "{ pilotFakes: true }"), 1, value);

  // A stand-in node says what the development server would get, and starts nothing.
  const bin = mkdtempSync(join(tmpdir(), "candidate-env-fakes-"));
  try {
    writeFileSync(join(bin, "node"), `#!/bin/bash\ncase "$1" in *candidate-target.mjs) exec "${process.execPath}" "$@";; esac\necho "$1 fakes=\${TERROIR_PILOT_FAKES:-}"\n`, { mode: 0o755 });
    const wrapped = (env, command = ["node", "scripts/local/dev-local.mjs"]) => {
      const run = spawnSync("bash", ["scripts/local/candidate-env.sh", ...command],
        { cwd: REPO_ROOT, env: { HOME: base.HOME, PATH: `${bin}:/usr/bin:/bin`, ...env }, encoding: "utf8", timeout: 10_000 });
      return [run.status, run.stdout.trim() || /REFUSING: TERROIR_PILOT_FAKES/.exec(run.stderr)?.[0]];
    };
    const refused = [1, "REFUSING: TERROIR_PILOT_FAKES"];
    assert.deepEqual(wrapped({ TERROIR_PILOT_FAKES: "on" }), [0, "scripts/local/dev-local.mjs fakes=on"]);
    assert.deepEqual(wrapped({ TERROIR_PILOT_FAKES: "on", CI: "" }), [0, "scripts/local/dev-local.mjs fakes=on"]);
    assert.deepEqual(wrapped({ TERROIR_PILOT_FAKES: "1" }), [0, "scripts/local/dev-local.mjs fakes="]);
    for (const CI of ["true", "1", "false", "0"]) assert.deepEqual(wrapped({ TERROIR_PILOT_FAKES: "on", CI }), refused, `CI=${CI}`);
    for (const command of [["pnpm", "dev"], ["node", "other.mjs"], ["node", "scripts/local/dev-local.mjs", "--port", "4000"]]) {
      assert.deepEqual(wrapped({ TERROIR_PILOT_FAKES: "on" }, command), refused, command.join(" "));
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

// A mise shim node must lose to the real node, but an earlier PATH entry (a test's
// stand-in pnpm) must keep its place, and a pnpm installed apart from node must
// still be found. In the first case the real node directory also holds a pnpm, so
// putting that directory first (the old behaviour) runs the wrong pnpm.
test("candidate-env puts the real node just before the shim and keeps earlier entries first", () => {
  const root = mkdtempSync(join(tmpdir(), "candidate-env-path-"));
  try {
    const dir = (name) => { const path = join(root, name); mkdirSync(path); return path; };
    const script = (path, body) => writeFileSync(path, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    const [stand, shim, withPnpm, nodeOnly, pnpmHome] = ["stand", "shim", "with-pnpm", "node-only", "pnpm-home"].map(dir);
    for (const real of [withPnpm, nodeOnly]) symlinkSync(process.execPath, join(real, "node"));
    script(join(withPnpm, "pnpm"), "echo real-node-dir-pnpm");
    script(join(shim, "node"), "echo shim-node-ran >&2; exit 97");
    script(join(shim, "mise"), '[ "$1 $2" = "which node" ] && echo "$STUB_REAL_NODE"');
    const report = 'echo "$0 node=$(command -v node)"';
    script(join(stand, "pnpm"), report);
    script(join(pnpmHome, "pnpm"), report);
    const run = (real, path) => spawnSync("bash", ["scripts/local/candidate-env.sh", "pnpm"], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 10_000,
      env: { HOME: process.env.HOME, PATH: path.join(":"), STUB_REAL_NODE: join(real, "node") },
    });

    const withStandIn = run(withPnpm, [stand, shim, pnpmHome, "/usr/bin", "/bin"]);
    assert.equal(withStandIn.status, 0, withStandIn.stderr);
    assert.equal(withStandIn.stdout.trim(), `${join(stand, "pnpm")} node=${join(withPnpm, "node")}`);

    const separate = run(nodeOnly, [shim, pnpmHome, "/usr/bin", "/bin"]);
    assert.equal(separate.status, 0, separate.stderr);
    assert.equal(separate.stdout.trim(), `${join(pnpmHome, "pnpm")} node=${join(nodeOnly, "node")}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
