// Which processes a browser run started, and whether they are all gone (browser-run.mjs).
//
// A process is ours when it was seen under the run's own child, shares a process group
// with one that was, or, after a run that did not end cleanly, is an app server launched
// for this checkout's port that started during the run and lost its parent. Every one is remembered by pid AND start time, so a pid that another
// program reuses is never killed.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, readlinkSync } from "node:fs";

import { pidAlive } from "../db/lock.mjs";
import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";
import { processStartTime } from "./live-verification.mjs";

/** How long what a run left behind gets to disappear after it was killed. */
export const TREE_GONE_MS = 5_000;
const APP_PORT = Number(new URL(CANDIDATE.app).port);
const LAUNCHER = "node scripts/local/dev-local\\.mjs";
const NEXT_DEV = `dev --hostname 127\\.0\\.0\\.1 --port ${APP_PORT}`;
/** The whole command lines scripts/local/dev-local.sh becomes, one after the other. A mention elsewhere is not one. */
const LAUNCHES = [
  "(?:\\S*/)?(?:ba)?sh (?:-c )?(?:\\./)?scripts/local/dev-local\\.sh",
  `(?:\\S*/)?bash scripts/local/candidate-env\\.sh ${LAUNCHER}`,
  `(?:\\S*/)?bash --noprofile --norc -c .* candidate-env ${LAUNCHER}`,
  `(?:\\S*/)?${LAUNCHER}`,
  `(?:(?:\\S*/)?node )?(?:\\S*/)?pnpm(?:\\.[cm]?js)? exec next ${NEXT_DEV}`,
  `(?:\\S*/)?(?:node|sh) .*/(?:next/dist/bin|\\.bin)/next ${NEXT_DEV}`,
].map((line) => new RegExp(`^${line}$`));
/** Next renames its server process, so the title carries no port: the port it listens on has to tell. */
const NEXT_SERVER = /^next-server(?: \(v[^)]*\))?$/;

/** "launch" for a command dev-local.sh becomes, "server" for a Next server on an unknown port, else null. */
export function appServerKind(command) {
  const line = command.trim();
  if (LAUNCHES.some((launch) => launch.test(line))) return "launch";
  return NEXT_SERVER.test(line) ? "server" : null;
}

/** Every process as pid, parent, group and start time. Never its arguments or environment. */
export function processTable() {
  const result = spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,stat=,lstart="], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 10_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  if (result.status !== 0) throw new Error("the process list could not be read");
  return result.stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), zombie: match[4].startsWith("Z"), started: match[5] }] : [];
  });
}

/** pid -> command line for the named processes. Read to recognise an app server; never printed. */
export function processCommands(pids) {
  if (pids.length === 0) return new Map();
  const result = spawnSync("ps", ["-ww", "-o", "pid=,command=", "-p", pids.join(",")], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 10_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  // ps exits 1 with no output when none of them exists any more.
  if (result.error || (result.status !== 0 && result.stderr)) throw new Error("the process commands could not be read");
  return new Map(result.stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? [[Number(match[1]), match[2]]] : [];
  }));
}

/** The working directory of a process, or null when it cannot be read. */
export function workingDirectory(pid) {
  if (process.platform === "linux") {
    try { return readlinkSync(`/proc/${pid}/cwd`); } catch { return null; }
  }
  const result = spawnSync("lsof", ["-a", "-d", "cwd", "-p", String(pid), "-Fn"], {
    encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  return /^n(\/.*)$/m.exec(result.stdout ?? "")?.[1] ?? null;
}

/**
 * The same from /proc, for IPv4. lsof 4.95 on Linux leaves out a process whose name opens a bracket and never closes it,
 * and Linux cuts the name of Next's server to `next-server (v1`.
 */
function procListeners(port) {
  const listening = readFileSync("/proc/net/tcp", "utf8").split("\n").map((line) => line.trim().split(/\s+/))
    .filter(([, local, , state]) => state === "0A" && Number.parseInt(local.split(":")[1], 16) === port);
  const sockets = new Set(listening.map((columns) => `socket:[${columns[9]}]`));
  const holds = (pid) => {
    try {
      return readdirSync(`/proc/${pid}/fd`).some((fd) => {
        try { return sockets.has(readlinkSync(`/proc/${pid}/fd/${fd}`)); } catch { return false; }
      });
    } catch { return false; }
  };
  return sockets.size === 0 ? [] : readdirSync("/proc").filter((name) => /^\d+$/.test(name) && holds(name)).map(Number);
}

/** The pids that listen on a TCP port. Throws when that cannot be told. */
export function portListeners(port) {
  const result = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
    encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  // lsof exits 1 with no output when nothing listens.
  if (result.error || (result.status !== 0 && (result.status !== 1 || result.stderr))) throw new Error(`what listens on port ${port} could not be read`);
  const pids = result.stdout.split("\n").filter(Boolean).map(Number);
  return pids.length === 0 && process.platform === "linux" ? procListeners(port) : pids;
}

/** The TCP ports a process listens on, or null when that cannot be read. */
export function listeningPorts(pid) {
  const result = spawnSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], {
    encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  if (result.error || (result.status !== 0 && (result.status !== 1 || result.stderr))) return null;
  return [...result.stdout.matchAll(/^n.*:(\d+)$/gm)].map((match) => Number(match[1]));
}

const identity = (row) => `${row.pid} ${row.started}`;

/**
 * Remembers `root` and everything seen under it. A web server Playwright started is
 * reparented when Playwright dies, so a walk made afterwards would miss it; one
 * recorded earlier is still known.
 */
export function trackTree(root, table = processTable) {
  const known = new Map();
  let rootExited = false;
  const sample = (rows = table()) => {
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const seenPids = new Set([...known.values()].map((row) => row.pid));
    const runnerGroup = byPid.get(process.pid)?.pgid;
    const alive = new Set(rows.filter((row) => (known.size === 0 ? !rootExited && row.pid === root : known.has(identity(row)))).map((row) => row.pid));
    for (let grew = true; grew;) {
      grew = false;
      // A group outlives its leader. It is ours only while a process of ours is in it, and
      // never when a stranger holds the pid of a leader we remember.
      const groups = new Set([...alive].map((pid) => byPid.get(pid).pgid)
        .filter((pgid) => pgid !== runnerGroup && (alive.has(pgid) || !byPid.has(pgid) || !seenPids.has(pgid))));
      for (const row of rows) {
        if (!alive.has(row.pid) && row.pid !== process.pid && (alive.has(row.ppid) || groups.has(row.pgid))) { alive.add(row.pid); grew = true; }
      }
    }
    const members = rows.filter((row) => alive.has(row.pid));
    for (const row of members) known.set(identity(row), row);
    return members.filter((row) => !row.zombie).map((row) => row.pid);
  };
  return {
    sample, read: () => table(),
    /** Once the child was reaped its bare pid proves nothing: another program may hold it. */
    exited: () => { rootExited = true; },
    adopt: (rows) => { for (const row of rows) known.set(identity(row), row); }, recorded: () => [...known.values()],
  };
}

/**
 * Finds app servers no sample caught: started after `before` was read, without a parent,
 * from this checkout, and tied to the app's port: launched by dev-local.sh's own command
 * line, or a Next server that listens on that port. One on another port, and a command
 * that only mentions these files, is someone else's. A server whose directory or ports
 * cannot be read, or that listens nowhere yet, is `unsure`: reported, never killed.
 */
export function orphanFinder(before, { root = REPO_ROOT, commands = processCommands, directory = workingDirectory, ports = listeningPorts } = {}) {
  const old = new Set(before.map(identity));
  return (rows) => {
    const fresh = rows.filter((row) => row.ppid === 1 && !row.zombie && !old.has(identity(row)));
    const named = commands(fresh.map((row) => row.pid));
    const found = { ours: [], unsure: [] };
    for (const row of fresh) {
      const kind = appServerKind(named.get(row.pid) ?? "");
      if (!kind) continue;
      const at = directory(row.pid);
      if (at !== null && at !== root) continue;
      const on = kind === "launch" ? [APP_PORT] : ports(row.pid);
      if (on?.length && !on.includes(APP_PORT)) continue;
      if (at === root && on?.length) found.ours.push(row);
      else found.unsure.push(row);
    }
    return found;
  };
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** SIGKILL. One that is already gone is fine, and one that may not be signalled stays in the next sample. */
function killPid(pid) {
  try { process.kill(pid, "SIGKILL"); } catch { /* the next look says whether it is gone */ }
}

/**
 * Without a process list: each recorded process by itself, killed only when its start time
 * still matches. `pids` still matched at the last look; `unsure` are alive but could not be
 * matched; `groups` lost their leader and still have a member nobody sampled.
 */
async function endRecorded(tree, { kill, alive, started, until }) {
  for (;;) {
    const pids = [];
    const unsure = [];
    const taken = new Set();
    for (const row of tree.recorded()) {
      if (!alive(row.pid)) continue;
      const now = started(row.pid);
      taken.add(row.pid);
      if (now === row.started) { pids.push(row.pid); kill(row.pid); }
      else if (now === null) unsure.push(row.pid);
      // Any other start time is someone else's process under a reused pid.
    }
    // A pid is not reused while its group exists, so a leader's pid that anyone holds is no lost group of ours.
    const groups = [...new Set(tree.recorded().map((row) => row.pgid))].filter((pgid) => pgid > 1 && !taken.has(pgid) && !alive(pgid) && alive(-pgid));
    if (pids.length + unsure.length + groups.length === 0 || Date.now() >= until) return { pids, unsure, groups };
    await wait(100);
  }
}

const groupOrPidAlive = (pid) => {
  if (pid > 0) return pidAlive(pid);
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
};

/**
 * Kills what is left of the run and says whether all of it is gone: two looks in a row
 * must find nothing, the second one after the deadline if need be. `pids` are confirmed to
 * be the run's and may still be alive; `unsure` pids and `groups` could not be confirmed;
 * `reason` says why. All empty means gone.
 */
export async function endTree(tree, {
  orphans = () => ({ ours: [], unsure: [] }), kill = killPid, alive = groupOrPidAlive, started = processStartTime, within = TREE_GONE_MS, onKill = () => {},
} = {}) {
  const until = Date.now() + within;
  let left = { pids: [], unsure: [], groups: [] };
  let reason;
  for (let quiet = 0; quiet < 2;) {
    try {
      const rows = tree.read();
      const { ours, unsure: lost } = orphans(rows);
      tree.adopt(ours);
      const members = tree.sample(rows);
      for (const pid of members) { onKill(pid); kill(pid); }
      left = { pids: members, unsure: lost.map((row) => row.pid).filter((pid) => !members.includes(pid)), groups: [] };
      reason = undefined;
      quiet = left.pids.length + left.unsure.length ? 0 : quiet + 1;
    } catch (error) {
      quiet = 0;
      reason = error.message;
    }
    if (quiet < 2) {
      if (quiet === 0 && Date.now() >= until) break;
      await wait(100);
    }
  }
  if (reason) left = await endRecorded(tree, { kill, alive, started, until: Date.now() + Math.min(within, 2_000) });
  return { ...left, reason };
}
