// Which processes a browser run started, and whether they are all gone (browser-run.mjs).
//
// A process is ours when it was seen under the run's own child, shares a process group
// with one that was, or is an app server of this checkout that started during the run and
// lost its parent. Every one is remembered by pid AND start time, so a pid that another
// program reuses is never killed.
import { spawnSync } from "node:child_process";
import { readlinkSync } from "node:fs";

import { pidAlive } from "../db/lock.mjs";
import { REPO_ROOT } from "./candidate-target.mjs";
import { processStartTime } from "./live-verification.mjs";

/** How long what a run left behind gets to disappear after it was killed. */
export const TREE_GONE_MS = 5_000;
/** The commands dev-local.sh becomes, one after the other. */
const APP_SERVER = /\bdev-local\.(?:sh|mjs)\b|\bnext(?:\/dist\/bin\/next)? dev\b|\bnext-server\b/;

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

/** The pids that listen on a TCP port. Throws when that cannot be told. */
export function portListeners(port) {
  const result = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
    encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  // lsof exits 1 with no output when nothing listens.
  if (result.error || (result.status !== 0 && (result.status !== 1 || result.stderr))) throw new Error(`what listens on port ${port} could not be read`);
  return result.stdout.split("\n").filter(Boolean).map(Number);
}

const identity = (row) => `${row.pid} ${row.started}`;

/**
 * Remembers `root` and everything seen under it. A web server Playwright started is
 * reparented when Playwright dies, so a walk made afterwards would miss it; one
 * recorded earlier is still known.
 */
export function trackTree(root, table = processTable) {
  const known = new Map();
  const sample = (rows = table()) => {
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const seenPids = new Set([...known.values()].map((row) => row.pid));
    const runnerGroup = byPid.get(process.pid)?.pgid;
    const alive = new Set(rows.filter((row) => (known.size === 0 ? row.pid === root : known.has(identity(row)))).map((row) => row.pid));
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
  return { sample, read: () => table(), adopt: (rows) => { for (const row of rows) known.set(identity(row), row); }, recorded: () => [...known.values()] };
}

/**
 * Finds app servers no sample caught: started after `before` was read, without a parent,
 * running this checkout's dev server from this checkout. The parent matters: an app or a
 * test someone else runs here still has the shell or runner that started it. A server
 * whose directory cannot be read is `unsure`: reported, never killed.
 */
export function orphanFinder(before, { root = REPO_ROOT, commands = processCommands, directory = workingDirectory } = {}) {
  const old = new Set(before.map(identity));
  return (rows) => {
    const fresh = rows.filter((row) => row.ppid === 1 && !row.zombie && !old.has(identity(row)));
    const named = commands(fresh.map((row) => row.pid));
    const found = { ours: [], unsure: [] };
    for (const row of fresh) {
      if (!APP_SERVER.test(named.get(row.pid) ?? "")) continue;
      const at = directory(row.pid);
      if (at === root) found.ours.push(row);
      else if (at === null) found.unsure.push(row);
    }
    return found;
  };
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** SIGKILL. One that is already gone is fine, and one that may not be signalled stays in the next sample. */
function killPid(pid) {
  try { process.kill(pid, "SIGKILL"); } catch { /* the next look says whether it is gone */ }
}

/** Without a process list: each recorded process by itself, killed only when its start time still matches. */
async function endRecorded(tree, { kill, alive, started, until }) {
  for (;;) {
    const left = new Set();
    for (const row of tree.recorded()) {
      if (!alive(row.pid)) continue;
      const now = started(row.pid);
      if (now !== null && now !== row.started) continue; // someone else's process under a reused pid
      left.add(row.pid);
      if (now !== null) kill(row.pid);
    }
    // A group with a live member that was never sampled cannot be checked, so it is only reported.
    for (const pgid of new Set(tree.recorded().map((row) => row.pgid))) if (pgid > 1 && !left.has(pgid) && alive(-pgid)) left.add(pgid);
    if (left.size === 0 || Date.now() >= until) return [...left];
    await wait(100);
  }
}

const groupOrPidAlive = (pid) => {
  if (pid > 0) return pidAlive(pid);
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
};

/**
 * Kills what is left of the run and says whether all of it is gone: two looks in a row
 * must find nothing. `pids` are what may still be alive; `reason` says why it could not
 * be confirmed. Both empty means gone.
 */
export async function endTree(tree, {
  orphans = () => ({ ours: [], unsure: [] }), kill = killPid, alive = groupOrPidAlive, started = processStartTime, within = TREE_GONE_MS, onKill = () => {},
} = {}) {
  const until = Date.now() + within;
  let pids = [];
  let reason;
  for (let quiet = 0; quiet < 2;) {
    try {
      const rows = tree.read();
      const { ours, unsure } = orphans(rows);
      tree.adopt(ours);
      const members = tree.sample(rows);
      for (const pid of members) { onKill(pid); kill(pid); }
      pids = [...members, ...unsure.map((row) => row.pid)];
      reason = undefined;
      quiet = pids.length ? 0 : quiet + 1;
    } catch (error) {
      quiet = 0;
      reason = error.message;
    }
    if (quiet < 2) {
      if (Date.now() >= until) break;
      await wait(100);
    }
  }
  if (reason) pids = await endRecorded(tree, { kill, alive, started, until: Date.now() + Math.min(within, 2_000) });
  return { pids, reason };
}
