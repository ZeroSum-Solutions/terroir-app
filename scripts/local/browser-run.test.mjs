// node --test scripts/local/browser-run.test.mjs — the browser half of verify:phase; no stack needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { DATA_DIRECTORY, DB_VOLUME, NETWORK, OWNED_ENDPOINTS } from "../db/stack.mjs";
import {
  PORT_SETTLE_MS, appPortHeld, appPortHolder, failOnStackChange, holdSignals, runPlaywright, superviseChild,
} from "./browser-run.mjs";
import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";
import { assertStackUnchanged } from "./live-stack.mjs";
import { endTree, orphanFinder, processTable, trackTree } from "./process-tree.mjs";
import { analyzePlaywright, verdict } from "./verify-phase.mjs";

const SCOPE = "e2e/pilot-scope.test.ts";
const browserReport = (statuses, file = "pilot-scope.test.ts") => ({
  suites: [{ file, specs: statuses.map((status) => ({ file, tests: [{ status, expectedStatus: "passed", projectName: "" }] })) }],
});

test("a browser run with a skipped, flaky, failed or zero test, or a file nobody named, is not ok", () => {
  const judge = (report, exit = 0) => verdict([analyzePlaywright(report, [SCOPE], [], exit)]);
  assert.equal(judge(browserReport(["expected"])).ok, true);
  for (const status of ["skipped", "flaky", "unexpected"]) assert.equal(judge(browserReport(["expected", status])).ok, false, status);
  assert.equal(judge(browserReport([])).ok, false);
  assert.equal(judge({ suites: [] }).ok, false);
  assert.equal(judge(browserReport(["expected"]), 1).ok, false, "a non-zero exit");
  const extra = analyzePlaywright({ suites: [...browserReport(["expected"]).suites, ...browserReport(["expected"], "pour-flow.test.ts").suites] }, [SCOPE]);
  assert.equal(verdict([extra]).ok, false);
  assert.match(extra.note, /not named: e2e\/pour-flow\.test\.ts/);
});

const CLUSTER = "7000000000000000001";
function stackFixture(change = () => {}) {
  const network = { id: "net-1" };
  const volumeObject = { Name: DB_VOLUME, Driver: "local", Options: null, Labels: { "com.supabase.cli.project": CANDIDATE.project } };
  const objects = {};
  const containers = {};
  for (const { name, port, host, hostPort, volume } of OWNED_ENDPOINTS) {
    objects[name] = {
      Id: `${name}-id`, State: { Running: true, StartedAt: "2026-01-01T00:00:00Z" },
      Config: { Labels: { "com.supabase.cli.project": CANDIDATE.project } },
      NetworkSettings: { Networks: { [NETWORK]: { NetworkID: network.id } }, Ports: { [port]: [{ HostIp: host, HostPort: hostPort }] } },
      ...(volume ? { Mounts: [{ Destination: DATA_DIRECTORY, Type: "volume", Name: volume }] } : {}),
    };
    containers[name] = { id: `${name}-id`, startedAt: "2026-01-01T00:00:00Z", ...(volume ? { volume } : {}) };
  }
  const cluster = { inside: CLUSTER, url: CLUSTER };
  change({ objects, network, cluster });
  return () => assertStackUnchanged({ networkId: "net-1", containers }, CLUSTER, {
    log: () => {}, networkId: () => network.id, inspect: (name, kind) => (kind === "volume" ? volumeObject : objects[name] ?? null),
    read: { container: () => `${cluster.inside}|${DATA_DIRECTORY}`, url: () => cluster.url },
  });
}

test("a stack that changed during a browser run fails it: recreated, restarted, another network or another cluster", () => {
  const passed = () => ({ runner: "playwright", passed: 6, failed: 0, skipped: 0, missing: [] });
  const judge = (check) => {
    const result = passed();
    const printed = [];
    const same = failOnStackChange(result, check, (line) => printed.push(line));
    return { same, ok: verdict([result]).ok, note: result.note, printed: printed.join("\n") };
  };
  assert.deepEqual(judge(stackFixture()), { same: true, ok: true, note: undefined, printed: "" });
  const [db, kong] = OWNED_ENDPOINTS.map((endpoint) => endpoint.name);
  const changes = {
    "another id": [({ objects }) => { objects[db].Id = "other"; }, /has another id than before/],
    "a restart": [({ objects }) => { objects[kong].State.StartedAt = "2026-01-01T00:05:00Z"; }, /has another startedAt than before/],
    "a stopped container": [({ objects }) => { objects[kong].State.Running = false; }, /is not this project's container/],
    "another network": [({ network }) => { network.id = "net-2"; }, /its network was recreated/],
    "another cluster": [({ cluster }) => { cluster.inside = cluster.url = "7000000000000000002"; }, /another cluster than before/],
    "a split target": [({ cluster }) => { cluster.url = "7000000000000000002"; }, /another cluster than the project's/],
  };
  for (const [name, [change, message]] of Object.entries(changes)) {
    const got = judge(stackFixture(change));
    assert.deepEqual([got.same, got.ok, got.note], [false, false, "the stack changed during the run"], name);
    assert.match(got.printed, message, name);
  }
  // A run that already failed has no result to mark; the change is still printed.
  const lines = [];
  assert.equal(failOnStackChange(undefined, stackFixture(changes["another id"][0]), (line) => lines.push(line)), false);
  assert.match(lines.join("\n"), /changed during the run/);
});

test("the browser run needs the app port free before it and after it", async () => {
  const base = { paths: [SCOPE], projects: [], env: {}, out: tmpdir() };
  let started = 0;
  const supervise = async () => { started += 1; return 0; };
  await assert.rejects(runPlaywright({ ...base, supervise, portHeld: async () => "EADDRINUSE" }), /REFUSING: 127\.0\.0\.1:3140 is already in use \(EADDRINUSE\)/);
  assert.equal(started, 0);
  const states = [null, "EADDRINUSE"];
  await assert.rejects(runPlaywright({ ...base, supervise, holder: () => undefined, portHeld: async () => states.shift() }), /still in use after the browser run/);
  assert.equal(started, 1);
  const failing = async () => { throw new Error("interrupted: the browser run timed out"); };
  const after = [null, "EADDRINUSE"];
  await assert.rejects(runPlaywright({ ...base, supervise: failing, holder: () => undefined, portHeld: async () => after.shift() }), /timed out; and 127\.0\.0\.1:3140 is still in use/);
  await assert.rejects(runPlaywright({ ...base, paths: ["e2e/pour-flow.test.ts"], supervise, portHeld: async () => null }), /not an admitted browser spec/);
  // A run that wrote no report is one failure, never zero tests.
  const none = await runPlaywright({ ...base, out: join(tmpdir(), "verify-phase-no-such-dir"), supervise, portHeld: async () => null });
  assert.equal(verdict([none]).ok, false);
});

test("a port that frees up while it is asked again counts as free", async () => {
  let asked = 0;
  const probe = async () => { asked += 1; if (asked < 3) throw Object.assign(new Error("busy"), { code: "EADDRINUSE" }); };
  assert.equal(await appPortHeld({ probe }), null);
  assert.equal(asked, 3);
  assert.equal(await appPortHeld({ within: 0, probe: async () => { throw Object.assign(new Error("busy"), { code: "EADDRINUSE" }); } }), "EADDRINUSE");
});

test("a free port must stay free: a server that binds it late is seen", async () => {
  const busy = () => { throw Object.assign(new Error("busy"), { code: "EADDRINUSE" }); };
  let asked = 0;
  const late = async () => { asked += 1; if (asked > 2) busy(); };
  assert.equal(await appPortHeld({ within: 0, settle: 2_000, probe: late }), "EADDRINUSE");
  assert.equal(asked, 3);
  const asks = [];
  await runPlaywright({ paths: [SCOPE], projects: [], env: {}, out: join(tmpdir(), "verify-phase-no-such-dir"), supervise: async () => 1, portHeld: async (ask) => { asks.push(ask?.settle ?? 0); return null; } });
  assert.deepEqual(asks, [0, PORT_SETTLE_MS]);
});

test("a listener on the port keeps the lock only when it is this checkout's, or cannot be placed", async () => {
  const at = { 1: "/another/checkout", 2: REPO_ROOT, 3: null };
  const holder = (...pids) => appPortHolder({ listeners: () => pids, directory: (pid) => at[pid] });
  assert.equal(holder(), undefined);
  assert.equal(holder(1), undefined);
  assert.deepEqual(holder(1, 2), { pids: [2] });
  assert.deepEqual(holder(3), { pids: [3] });
  assert.deepEqual(appPortHolder({ listeners: () => { throw new Error("no lsof"); } }), { pids: [], reason: "no lsof" });
  const run = (options) => {
    const states = [null, "EADDRINUSE"];
    return runPlaywright({ paths: [SCOPE], projects: [], env: {}, out: tmpdir(), supervise: async () => 0, portHeld: async () => states.shift(), ...options })
      .then(() => assert.fail("not refused"), (error) => error);
  };
  assert.deepEqual((await run({ holder: () => ({ pids: [2] }) })).stillRunning, { pids: [2] });
  assert.equal((await run({ holder: () => undefined })).stillRunning, undefined);
  // What the supervisor could not end is reported with a free port and with a held one.
  const failed = async () => { throw Object.assign(new Error("left"), { stillRunning: { pids: [9] } }); };
  assert.deepEqual((await run({ supervise: failed, holder: () => undefined })).stillRunning, { pids: [9] });
  assert.deepEqual((await run({ supervise: failed, portHeld: async () => null })).stillRunning, { pids: [9] });
});

/** A child that starts its own server-like process in another process group, as Playwright starts a web server. */
const PARENT = (onInt) => `
  const { spawn } = require("node:child_process");
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  process.on("SIGINT", () => { ${onInt} });
  console.log(server.pid);
  setInterval(() => {}, 1000);`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid) {
  for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
  return !alive(pid);
}

/** Runs PARENT under the supervisor with its output in a file, so the test can read the server's pid. */
async function supervised(onInt, options, afterStart = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "verify-phase-"));
  const file = join(dir, "out");
  const fd = openSync(file, "w");
  try {
    const run = superviseChild(process.execPath, ["-e", PARENT(onInt)], { env: process.env, log: () => {}, stdio: ["ignore", fd, "ignore"], ...options });
    const outcome = run.then((status) => ({ status }), (error) => ({ error: error.message, ...(error.stillRunning ? { stillRunning: error.stillRunning } : {}) }));
    let pid = 0;
    for (let i = 0; i < 400 && !pid; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 25); });
      pid = Number(readFileSync(file, "utf8").trim());
    }
    assert.ok(pid > 0 && alive(pid), "the detached process started");
    afterStart(pid);
    return { ...await outcome, serverGone: await gone(pid) };
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a stopped run is asked to clean up first, and what it leaves behind is killed", async () => {
  const controller = new AbortController();
  const stopped = await supervised("process.exit(0)", { grace: 15_000, signal: controller.signal }, () => controller.abort("SIGTERM"));
  assert.deepEqual(stopped, { error: "interrupted: the browser run was stopped by SIGTERM", serverGone: true });
});

test("a run that times out and ignores the request is killed, with the detached process it started", async () => {
  const hung = await supervised("", { timeout: 6_000, grace: 200 });
  assert.deepEqual(hung, { error: "interrupted: the browser run timed out after 6000 ms", serverGone: true });
});

test("the supervisor returns the exit status, refuses an unbounded timeout and a run stopped before it began", async () => {
  const env = process.env;
  assert.equal(await superviseChild(process.execPath, ["-e", "process.exit(3)"], { env, log: () => {} }), 3);
  for (const timeout of [0, 900_001, Infinity, "5"]) {
    await assert.rejects(superviseChild(process.execPath, ["-e", ""], { env, timeout }), /refuses timeout/, String(timeout));
  }
  await assert.rejects(superviseChild(process.execPath, ["-e", ""], { env, signal: AbortSignal.abort("SIGINT") }), /stopped by SIGINT before the browser run started/);
  await assert.rejects(superviseChild("/no/such/command", [], { env, log: () => {} }), /could not start/);
});

/** Starts a detached server, then dies after `ms` without telling anyone, as a crashed Playwright does. */
const CRASH = (ms) => `
  const { spawn } = require("node:child_process");
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "scripts/local/dev-local.mjs"], { detached: true, stdio: "ignore" });
  console.log(server.pid);
  setTimeout(() => process.kill(process.pid, "SIGKILL"), ${ms});`;

async function crashed(ms, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "verify-phase-"));
  let pid = 0;
  const fd = openSync(join(dir, "out"), "w");
  try {
    const run = superviseChild(process.execPath, ["-e", CRASH(ms)], { env: process.env, log: () => {}, stdio: ["ignore", fd, "ignore"], ...options });
    await assert.rejects(run, /^Error: interrupted: the browser run was stopped by SIGKILL$/);
    pid = Number(readFileSync(join(dir, "out"), "utf8").trim());
    assert.ok(pid > 0);
    return !alive(pid);
  } finally {
    if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL"); // a failing test leaves no server either
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a run that dies 700 ms after it started its server leaves no server behind", async () => {
  assert.equal(await crashed(700), true);
  // The start is sampled fast enough on its own, without the search for lost servers.
  assert.equal(await crashed(700, { finder: () => undefined }), true);
});

// Orphans go to pid 1 on macOS, where the stack runs; a Linux session can hand them to another process.
test("a run that dies before any sample saw its server leaves no server behind", { skip: process.platform !== "darwin" }, async () => {
  assert.equal(await crashed(0), true);
});

test("the search for lost servers leaves one that belongs to someone else alone", async () => {
  // The same command in this directory, with its parent (this test) alive.
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "scripts/local/dev-local.mjs"], { cwd: REPO_ROOT, stdio: "ignore" });
  try {
    assert.equal(await superviseChild(process.execPath, ["-e", ""], { env: process.env, log: () => {} }), 0);
    assert.equal(alive(other.pid), true);
  } finally {
    other.kill("SIGKILL");
  }
});

const row = (pid, ppid, pgid, started = "Mon 1") => ({ pid, ppid, pgid, started, zombie: false });

test("the tree keeps an orphaned group, and never takes a stranger that reused a pid", () => {
  const tables = [
    [row(10, 1, 10), row(11, 10, 11), row(12, 11, 11), row(90, 1, 90)],
    // The root and the group leader are gone; the server is reparented but keeps its group.
    [row(12, 1, 11), row(13, 1, 11), row(90, 1, 90)],
    // Every remembered pid now belongs to someone else.
    [row(10, 1, 10, "Tue 2"), row(11, 1, 11, "Tue 2"), row(14, 11, 11, "Tue 2")],
  ];
  const tree = trackTree(10, () => tables.shift());
  assert.deepEqual(tree.sample(), [10, 11, 12]);
  assert.deepEqual(tree.sample(), [12, 13]);
  assert.deepEqual(tree.sample(), []);
});

test("a group is not ours once nobody of ours is in it, even when its leader's pid was reused and is gone", () => {
  const tables = [
    [row(10, 1, 10), row(11, 10, 10)],
    [row(10, 1, 10)],
    // A stranger took pid 11, led a group, and left a member behind.
    [row(10, 1, 10), row(50, 1, 11, "Tue 2")],
    // A stranger holds the remembered leader's pid while a process of ours keeps the number.
    [row(10, 1, 10, "Tue 2"), row(51, 1, 10, "Tue 2")],
  ];
  const tree = trackTree(10, () => tables.shift());
  assert.deepEqual(tree.sample(), [10, 11]);
  assert.deepEqual(tree.sample(), [10]);
  assert.deepEqual(tree.sample(), [10]);
  assert.deepEqual(tree.sample(), []);

  const looks = [[row(10, 1, 10), row(12, 10, 10)], [row(12, 1, 10), row(10, 1, 10, "Tue 2"), row(51, 1, 10, "Tue 2")]];
  const other = trackTree(10, () => looks.shift());
  assert.deepEqual(other.sample(), [10, 12]);
  assert.deepEqual(other.sample(), [12], "a stranger now leads the group");
});

test("an app server no sample caught is found by its command, its directory and its missing parent", () => {
  const before = [row(20, 1, 20)];
  const rows = [row(20, 1, 20), row(21, 1, 21), row(22, 1, 22), row(23, 1, 23), row(24, 5, 24), row(25, 1, 25)];
  const server = "node scripts/local/dev-local.mjs";
  const command = new Map([[20, server], [21, server], [22, "node next/dist/bin/next dev --port 3140"], [23, "node other.mjs"], [24, server], [25, "next-server (v16)"]]);
  const at = { 21: "/here", 22: "/elsewhere", 23: "/here", 25: null };
  const asked = [];
  const find = orphanFinder(before, { root: "/here", commands: (pids) => { asked.push(...pids); return command; }, directory: (pid) => at[pid] });
  const { ours, unsure } = find(rows);
  assert.deepEqual([ours.map((r) => r.pid), unsure.map((r) => r.pid)], [[21], [25]]);
  assert.deepEqual(asked, [21, 22, 23, 25], "one that ran before, or has a parent, is never looked at");
});

test("the end of a run is confirmed by two quiet looks; what cannot be killed or placed is reported", async () => {
  const killed = [];
  const over = (tables, options) => {
    let last;
    const tree = trackTree(10, () => { last = tables.length ? tables.shift() : last; if (last instanceof Error) throw last; return last; });
    tree.sample();
    return endTree(tree, { kill: (pid) => killed.push(pid), within: 300, ...options });
  };
  const start = [row(10, 1, 10), row(11, 10, 11)];
  assert.deepEqual(await over([start, [row(11, 1, 11)], []]), { pids: [], reason: undefined });
  assert.deepEqual(killed.splice(0), [11]);
  assert.deepEqual(await over([start, [row(11, 1, 11)]]), { pids: [11], reason: undefined });
  assert.deepEqual(await over([start, []], { orphans: () => ({ ours: [], unsure: [row(30, 1, 30)] }) }), { pids: [30], reason: undefined });
  // One failed read is retried.
  killed.length = 0;
  assert.deepEqual(await over([start, new Error("no list"), [row(11, 1, 11)], []]), { pids: [], reason: undefined });
  assert.deepEqual(killed.splice(0), [11]);
  // The list never comes back: each recorded process is checked by itself. 11 is still ours, 10 is someone else's now.
  const gone = new Set();
  const single = { kill: (pid) => { killed.push(pid); gone.add(pid); }, alive: (pid) => pid > 0 && !gone.has(pid), started: (pid) => (pid === 11 ? "Mon 1" : "Tue 2") };
  assert.deepEqual(await over([start, new Error("no list")], single), { pids: [], reason: "no list" });
  assert.deepEqual(killed, [11]);
});

test("when the process list cannot be read at the end, the recorded server is still killed and the run is not confirmed clean", async () => {
  let broken = false;
  const table = () => { if (broken) throw new Error("the process list could not be read"); return processTable(); };
  const run = await supervised("", { timeout: 1_500, grace: 200, table, end: (tree, options) => { broken = true; return endTree(tree, { ...options, within: 500 }); } });
  assert.equal(run.serverGone, true);
  assert.deepEqual(run.stillRunning, { pids: [], reason: "the process list could not be read" });
  assert.match(run.error, /timed out after 1500 ms; and it is not confirmed that everything it started is gone/);
});

test("a server that survives the kill is named in the rejection", async () => {
  let server = 0;
  const run = superviseChild(process.execPath, ["-e", ""], { env: process.env, log: () => {}, end: async () => ({ pids: [4242], reason: undefined }) });
  await assert.rejects(run, (error) => { server = error.stillRunning.pids[0]; return /pid 4242 may still be running/.test(error.message); });
  assert.equal(server, 4242);
});

test("the first stop signal is held as an abort with its exit code; the handlers go with release", () => {
  const target = new EventEmitter();
  const held = holdSignals(target);
  assert.equal(held.exitCode(), 1);
  target.emit("SIGTERM");
  target.emit("SIGINT");
  assert.equal(held.signal.reason, "SIGTERM");
  assert.equal(held.exitCode(), 143);
  held.release();
  assert.equal(target.listenerCount("SIGTERM") + target.listenerCount("SIGINT") + target.listenerCount("SIGHUP"), 0);
});
