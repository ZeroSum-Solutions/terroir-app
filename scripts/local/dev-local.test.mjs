import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { pathToFileURL } from "node:url";
import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";
import { appEnvironment } from "./dev-local.mjs";
import { parsePrivateOrigin } from "./serve-private.mjs";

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
    pnpm: `require('fs').appendFileSync(${JSON.stringify(marker + ".calls")}, JSON.stringify(process.argv.slice(2))+'\\n');if (process.argv[4] === 'build' && ${Boolean(topology.buildFails)}) process.exit(1);require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({args:process.argv.slice(2), keys:Object.keys(process.env), app:process.env.NEXT_PUBLIC_APP_URL, addressHeader:process.env.TERROIR_CLIENT_ADDRESS_HEADER, db:process.env.NEXT_PUBLIC_SUPABASE_URL}));`,
  })) writeFileSync(join(dir, name), `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  return { dir, marker, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, OPENROUTER_API_KEY: "synthetic-sentinel", SENTRY_AUTH_TOKEN: "synthetic-sentinel", HTTP_PROXY: "http://sentinel.invalid" }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
function launch(f, args = []) {
  return spawnSync("bash", ["scripts/local/dev-local.sh", ...args], { cwd: REPO_ROOT, env: f.env, encoding: "utf8", timeout: 5000 });
}
// The same clean wrapper and launcher, with only the port probe replaced, so a
// launch that must succeed does not depend on whether another process on this
// machine holds the real application port. The probe records what it was asked.
// With `bare`, the launcher runs without the wrapper and gets exactly that environment.
function launchWithFreePort(f, module = "dev-local.mjs", call = "runDevLocal", options = "", bare = null) {
  const harness = join(f.dir, "harness.mjs");
  const probes = join(f.dir, "probes.json");
  const launcher = pathToFileURL(join(REPO_ROOT, "scripts/local", module)).href;
  writeFileSync(harness, `import { writeFileSync } from "node:fs";
import { ${call} } from ${JSON.stringify(launcher)};
const seen = [];
await ${call}({ ${options}probe: async (port, host) => { seen.push([port, host]); } });
writeFileSync(${JSON.stringify(probes)}, JSON.stringify(seen));
`);
  const [command, args] = bare ? [process.execPath, [harness]] : ["bash", ["scripts/local/candidate-env.sh", "node", harness]];
  const result = spawnSync(command, args, { cwd: REPO_ROOT, env: bare ?? f.env, encoding: "utf8", timeout: 5000 });
  return { ...result, probes: existsSync(probes) ? JSON.parse(readFileSync(probes, "utf8")) : null };
}
// Holds the real application port for the callback. When another process already
// holds it, that is the occupied state under test; only our own listener is closed.
async function withAppPortHeld(callback) {
  // Drop every connection at once: server.close() waits for open ones, so a stray
  // local client (a port scanner, for one) would otherwise hang this test for good.
  const server = createServer((socket) => { socket.on("error", () => {}); socket.destroy(); });
  const listen = () => new Promise((resolve, reject) => {
    server.removeAllListeners("listening").removeAllListeners("error");
    server.once("error", (error) => (error.code === "EADDRINUSE" ? resolve(false) : reject(error)));
    server.listen(3140, "127.0.0.1", () => resolve(true));
  });
  // This test in another checkout holds the port for under a second and then lets go, which
  // would free it under the launch. Wait to hold it; only a lasting holder counts as busy.
  let own = await listen();
  for (const until = Date.now() + 15_000; !own && Date.now() < until; own = await listen()) await new Promise(resolve => setTimeout(resolve, 100));
  try { return await callback(); } finally { if (own) await new Promise(resolve => server.close(resolve)); }
}
test("guarded launch strips provider credentials and pins app/API origin", () => {
  const f = fixture();
  try {
    // changed: launches through the wrapper with a recording probe instead of
    // dev-local.sh, so the result no longer depends on the machine's port 3140.
    const result = launchWithFreePort(f);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.probes, [[3140, "127.0.0.1"]]);
    const proof = JSON.parse(readFileSync(f.marker, "utf8"));
    assert.equal(proof.app, CANDIDATE.app);
    assert.equal(proof.db, CANDIDATE.api);
    assert.deepEqual(proof.args, ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", "3140"]);
    for (const key of ["OPENROUTER_API_KEY", "SENTRY_AUTH_TOKEN", "HTTP_PROXY"]) assert.ok(!proof.keys.includes(key));
  } finally { f.cleanup(); }
});
test("every start makes its own cookie secrets, takes none from outside and prints none", () => {
  const names = ["ACTIVE_RESTAURANT_COOKIE_SECRET", "TERROIR_AGE_COOKIE_SECRET"];
  const made = [1, 2].flatMap(() => { const env = appEnvironment({}, CANDIDATE.app); return names.map((name) => env[name]); });
  for (const value of made) assert.match(value, /^[a-f0-9]{64}$/);
  assert.equal(new Set(made).size, 4);
  const f = fixture();
  f.env.TERROIR_AGE_COOKIE_SECRET = "synthetic-sentinel";
  try {
    const result = launchWithFreePort(f);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(JSON.parse(readFileSync(f.marker, "utf8")).keys.includes("TERROIR_AGE_COOKIE_SECRET"));
    assert.doesNotMatch(result.stdout + result.stderr, /[a-f0-9]{64}|synthetic-sentinel/);
  } finally { f.cleanup(); }
});
test("the lane fakes switch reaches the development server and stops a private production start", () => {
  const f = fixture();
  // The wrapper gives the switch to dev-local.mjs alone, so this gives it to the launchers' own guards.
  const env = { HOME: f.env.HOME, PATH: f.env.PATH, TERROIR_PILOT_FAKES: "on" };
  try {
    const dev = launchWithFreePort(f, undefined, undefined, undefined, env);
    assert.equal(dev.status, 0, dev.stderr);
    assert.ok(JSON.parse(readFileSync(f.marker, "utf8")).keys.includes("TERROIR_PILOT_FAKES"));
    rmSync(`${f.marker}.calls`);
    const served = launchWithFreePort(f, "serve-private.mjs", "servePrivate", 'args: ["--origin=https://studio.example.ts.net"], ', env);
    assert.notEqual(served.status, 0);
    assert.match(served.stderr, /REFUSING/);
    assert.equal(existsSync(`${f.marker}.calls`), false);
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
  // The stack check refuses at its last step, so the real script runs its guard, its launcher and
  // every stand-in, each a Node process, and stops before it looks at the application port.
  const refused = fixture({}, true, "127.0.0.1", { kong: { Config: { Labels: { "com.supabase.cli.project": "wrong-project" } } } });
  const f = fixture();
  try {
    const preload = join(f.dir, "preload.cjs");
    const executed = join(f.dir, "preload-executed");
    writeFileSync(preload, `require('fs').writeFileSync(${JSON.stringify(executed)}, 'unexpected');`);
    const options = `--require=${preload}`;
    // The trap works: a Node process that does get the variable leaves the file.
    assert.equal(spawnSync(process.execPath, ["-e", ""], { env: { ...f.env, NODE_OPTIONS: options }, timeout: 5000 }).status, 0);
    assert.equal(existsSync(executed), true);
    rmSync(executed);

    refused.env.NODE_OPTIONS = options;
    const viaScript = launch(refused);
    assert.notEqual(viaScript.status, 0);
    assert.match(viaScript.stderr, /Candidate API\/database container identity\/network\/port is unverified/);
    assert.equal(existsSync(refused.marker), false);
    assert.equal(existsSync(executed), false);

    // The same wrapper with a free port reaches the stand-in pnpm, itself a Node process.
    f.env.NODE_OPTIONS = options;
    const launched = launchWithFreePort(f);
    assert.equal(launched.status, 0, launched.stderr);
    assert.equal(existsSync(f.marker), true);
    assert.equal(existsSync(executed), false);
  } finally { f.cleanup(); refused.cleanup(); }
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
  const f = fixture();
  try {
    // changed: a port already held by another process counts as occupied rather
    // than failing the test's own listen; the refusal must name the busy port.
    const { code, stderr } = await withAppPortHeld(() => new Promise((resolve, reject) => {
      const child = spawn("bash", ["scripts/local/dev-local.sh"], { cwd: REPO_ROOT, env: f.env, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("error", reject); child.once("close", (code) => resolve({ code, stderr }));
    }));
    assert.notEqual(code, 0);
    assert.match(stderr, /EADDRINUSE[^\n]*3140/);
    assert.equal(existsSync(f.marker), false);
  } finally { f.cleanup(); }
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

const PRIVATE_ORIGIN = "https://studio.example.ts.net:8443";
const servePrivate = (f, origin = PRIVATE_ORIGIN) => launchWithFreePort(f, "serve-private.mjs", "servePrivate", `args: ${JSON.stringify([`--origin=${origin}`])}, `);

test("the private server builds for its origin, then listens on loopback only", () => {
  const f = fixture();
  try {
    const result = servePrivate(f);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.probes, [[3145, "127.0.0.1"]]);
    const calls = readFileSync(`${f.marker}.calls`, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(calls, [["exec", "next", "build"], ["exec", "next", "start", "--hostname", "127.0.0.1", "--port", "3145"]]);
    const proof = JSON.parse(readFileSync(f.marker, "utf8"));
    assert.equal(proof.app, PRIVATE_ORIGIN);
    assert.equal(proof.addressHeader, "x-forwarded-for");
    assert.equal(proof.db, CANDIDATE.api);
    for (const key of ["OPENROUTER_API_KEY", "SENTRY_AUTH_TOKEN", "HTTP_PROXY"]) assert.ok(!proof.keys.includes(key));
  } finally { f.cleanup(); }
});

test("the private server refuses a public, plain or malformed origin", () => {
  assert.equal(parsePrivateOrigin([`--origin=${PRIVATE_ORIGIN}`]), PRIVATE_ORIGIN);
  for (const args of [[], ["--origin="], ["--origin=http://studio.example.ts.net"], ["--origin=https://terroir.example.com"],
    ["--origin=https://studio.example.ts.net/"], ["--origin=https://studio.example.ts.net/pilot"], ["--origin=https://user:pw@studio.example.ts.net"],
    ["--origin=https://evil.example/.ts.net"], ["--origin=https://notts.net"], ["--origin=https://.ts.net"], ["--origin=https://a..ts.net"], ["--origin=https://studio.example.ts.net:0"], [`--origin=${PRIVATE_ORIGIN}`, "--port=1"]]) {
    assert.throws(() => parsePrivateOrigin(args), /REFUSING/, JSON.stringify(args));
  }
});

test("the private server starts nothing on an unverified stack or after a failed build", () => {
  for (const f of [fixture({ API_URL: "http://127.0.0.1:57321" }), fixture({}, false), fixture({}, true, "0.0.0.0")]) {
    try {
      assert.notEqual(servePrivate(f).status, 0);
      assert.equal(existsSync(`${f.marker}.calls`), false);
    } finally { f.cleanup(); }
  }
  const f = fixture({}, true, "127.0.0.1", { buildFails: true });
  try {
    assert.notEqual(servePrivate(f).status, 0);
    assert.equal(readFileSync(`${f.marker}.calls`, "utf8").trim().split("\n").length, 1);
  } finally { f.cleanup(); }
});
