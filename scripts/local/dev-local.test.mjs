import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";

// CLI fixtures only: these tests never start Next, Docker or Supabase.
function fixture(statusOverrides = {}, validContainer = true, bindAddress = "127.0.0.1", topology = {}) {
  const dir = mkdtempSync(join(tmpdir(), "terroir-launch-"));
  const marker = join(dir, "launched.json");
  const status = { API_URL: CANDIDATE.api, DB_URL: CANDIDATE.db, PUBLISHABLE_KEY: "synthetic-public", SERVICE_ROLE_KEY: "synthetic-service", ...statusOverrides };
  const container = { Config: { Labels: { "com.supabase.cli.project": validContainer ? CANDIDATE.project : "terroir-vw-local" } }, State: { Running: true }, NetworkSettings: { Ports: { "5432/tcp": [{ HostPort: "58322", HostIp: bindAddress }] } } };
  const networkName = "terroir-rebuild-local-loopback";
  const network = { Id: "fixture-network", Driver: "bridge", Options: { "com.docker.network.bridge.host_binding_ipv4": "127.0.0.1" }, ...topology.network };
  container.NetworkSettings.Networks = { [networkName]: { NetworkID: network.Id } };
  const kong = { Config: { Labels: { "com.supabase.cli.project": CANDIDATE.project } }, State: { Running: true }, NetworkSettings: { Ports: { "8000/tcp": [{ HostPort: "58321", HostIp: "127.0.0.1" }] }, Networks: { [networkName]: { NetworkID: network.Id } } }, ...topology.kong };
  for (const [name, body] of Object.entries({
    supabase: `console.log(${JSON.stringify(JSON.stringify(status))});`,
    docker: `const result = process.argv[2] === 'network' ? (process.argv[4] === ${JSON.stringify(networkName)} ? ${JSON.stringify([network])} : []) : process.argv[3] === ${JSON.stringify(CANDIDATE.kong)} ? ${JSON.stringify([kong])} : ${JSON.stringify([container])};console.log(JSON.stringify(result));`,
    pnpm: `require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({args:process.argv.slice(2), keys:Object.keys(process.env), app:process.env.NEXT_PUBLIC_APP_URL, db:process.env.NEXT_PUBLIC_SUPABASE_URL}));`,
  })) writeFileSync(join(dir, name), `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  return { dir, marker, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, OPENROUTER_API_KEY: "synthetic-sentinel", SENTRY_AUTH_TOKEN: "synthetic-sentinel", HTTP_PROXY: "http://sentinel.invalid" }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
function launch(f, args = []) {
  return spawnSync("bash", ["scripts/local/dev-local.sh", ...args], { cwd: REPO_ROOT, env: f.env, encoding: "utf8", timeout: 5000 });
}
test("guarded launch strips provider credentials and pins app/API origin", () => {
  const f = fixture();
  try {
    const result = launch(f);
    assert.equal(result.status, 0, result.stderr);
    const proof = JSON.parse(readFileSync(f.marker, "utf8"));
    assert.equal(proof.app, CANDIDATE.app);
    assert.equal(proof.db, CANDIDATE.api);
    assert.deepEqual(proof.args, ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", "3140"]);
    for (const key of ["OPENROUTER_API_KEY", "SENTRY_AUTH_TOKEN", "HTTP_PROXY"]) assert.ok(!proof.keys.includes(key));
  } finally { f.cleanup(); }
});
test("wrong API, wrong SQL, missing keys and wrong container cannot launch", () => {
  for (const [overrides, valid] of [[{ API_URL: "http://127.0.0.1:57321" }, true], [{ DB_URL: CANDIDATE.db.replace("58322", "57322") }, true], [{ SERVICE_ROLE_KEY: "" }, true], [{}, false]]) {
    const f = fixture(overrides, valid);
    try {
      assert.notEqual(launch(f).status, 0);
      assert.equal(existsSync(f.marker), false);
    } finally { f.cleanup(); }
  }
});
test("CLI port override is rejected before app launch", () => {
  const f = fixture();
  try {
    assert.notEqual(launch(f, ["-p", "3000"]).status, 0);
    assert.equal(existsSync(f.marker), false);
  } finally { f.cleanup(); }
});
test("wildcard and LAN database bindings cannot admit application startup", () => {
  for (const ip of ["0.0.0.0", "::", "192.168.1.2", ""]) {
    const f = fixture({}, true, ip);
    try {
      assert.notEqual(launch(f).status, 0);
      assert.equal(existsSync(f.marker), false);
    } finally { f.cleanup(); }
  }
});
test("environment is scrubbed before the first Node process", () => {
  const f = fixture();
  try {
    const preload = join(f.dir, "preload.cjs");
    const executed = join(f.dir, "preload-executed");
    writeFileSync(preload, `require('fs').writeFileSync(${JSON.stringify(executed)}, 'unexpected');`);
    f.env.NODE_OPTIONS = `--require=${preload}`;
    assert.equal(launch(f).status, 0);
    assert.equal(existsSync(executed), false);
  } finally { f.cleanup(); }
});
test("failed or malformed status output cannot print credentials", () => {
  for (const body of ["console.log('synthetic-private-sentinel');process.exit(1);", "console.log('synthetic-private-sentinel');"]) {
    const f = fixture();
    try {
      writeFileSync(join(f.dir, "supabase"), `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
      const result = launch(f);
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stdout + result.stderr, /synthetic-private-sentinel/);
      assert.equal(existsSync(f.marker), false);
    } finally { f.cleanup(); }
  }
});
test("occupied candidate app port refuses to launch or choose another port", async () => {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(3140, "127.0.0.1", resolve); });
  const f = fixture();
  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn("bash", ["scripts/local/dev-local.sh"], { cwd: REPO_ROOT, env: f.env, stdio: "ignore" });
      child.once("error", reject); child.once("exit", resolve);
    });
    assert.notEqual(code, 0);
    assert.equal(existsSync(f.marker), false);
  } finally { server.close(); f.cleanup(); }
});

test("unsafe API bindings, identity and network cannot admit application startup", () => {
  const networkName = "terroir-rebuild-local-loopback";
  const cases = [
    ...["0.0.0.0", "::", "192.168.1.2", ""].map(HostIp => ({ kong: { NetworkSettings: { Ports: { "8000/tcp": [{ HostPort: "58321", HostIp }] }, Networks: { [networkName]: { NetworkID: "fixture-network" } } } } })),
    { kong: { State: { Running: false } } },
    { kong: { Config: { Labels: { "com.supabase.cli.project": "wrong-project" } } } },
    { kong: { NetworkSettings: { Ports: { "8000/tcp": [{ HostPort: "57321", HostIp: "127.0.0.1" }] }, Networks: { [networkName]: { NetworkID: "fixture-network" } } } } },
    { kong: { NetworkSettings: { Ports: { "8000/tcp": [{ HostPort: "58321", HostIp: "127.0.0.1" }] }, Networks: { [networkName]: { NetworkID: "wrong-network" } } } } },
    { network: { Driver: "host" } },
    { network: { Options: { "com.docker.network.bridge.host_binding_ipv4": "0.0.0.0" } } },
  ];
  for (const topology of cases) {
    const f = fixture({}, true, "127.0.0.1", topology);
    try {
      assert.notEqual(launch(f).status, 0);
      assert.equal(existsSync(f.marker), false);
    } finally { f.cleanup(); }
  }
});
