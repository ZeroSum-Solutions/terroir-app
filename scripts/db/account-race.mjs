// Two sessions at once for migration 0182: an account is deleted while its actor is created or turned on.
//
//   bash scripts/local/candidate-env.sh node scripts/db/account-race.mjs
//
// Local candidate stack only, under the stack lock. The schedules are in supabase/tests/0182-concurrency
// (README.md there). They commit synthetic rows, so teardown.sql runs before the first schedule and after each one.
// Before the schedules it proves that teardown.sql refuses, and deletes nothing, when a fixture account is linked to
// anything else. Nothing is written before the checks pass, and they refuse a stack without 0182.
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { confirmCluster, stackReaders } from "../local/live-stack.mjs";
import { clusterGuardSql } from "../local/live-verification.mjs";
import { acquireStackLock } from "./lock.mjs";
import { forwardMigrations } from "./migrations.mjs";
import { DB_CONTAINER, assertHistoryMatches, assertOwnedStack, candidateStatus, pinnedQuery, redact, requireNetworkId } from "./stack.mjs";

export const SCHEDULE_DIR = "supabase/tests/0182-concurrency";
const STEP_TIMEOUT_MS = 30_000;
const WAIT_TIMEOUT_MS = 15_000;
// The server ends a session this script left behind, so its locks cannot stay.
const SESSION_LIMITS = "-c statement_timeout=30s -c idle_in_transaction_session_timeout=30s";

/** The first session stays open until the second is seen waiting for it. */
export const SCHEDULES = [
  { name: "deletion, then own restaurant", first: ["D", "delete-account.sql", "deleted"], second: ["C", "create-own.sql", "42501 SETUP_ACTOR_DISABLED"], check: ["check-refused.sql", "refused, no actor"] },
  { name: "own restaurant, then deletion", first: ["C", "create-own.sql", "accepted"], second: ["D", "delete-account.sql", "deleted"], check: ["check-turned-off.sql", "created, then turned off"] },
  { name: "deletion, then access from an owner", first: ["D", "delete-account.sql", "deleted"], second: ["C", "invite.sql", "22023 TEAM_ACCOUNT_UNAVAILABLE"], check: ["check-refused.sql", "refused, no actor"] },
  { name: "access from an owner, then deletion", first: ["C", "invite.sql", "accepted"], second: ["D", "delete-account.sql", "deleted"], check: ["check-turned-off.sql", "created, then turned off"] },
  { name: "deletion, then turned on", first: ["D", "delete-account.sql", "deleted"], second: ["C", "turn-on.sql", "stays off"], check: ["check-stays-off.sql", "off"] },
  { name: "turned on, then deletion", first: ["C", "turn-on.sql", "on"], second: ["D", "delete-account.sql", "deleted"], check: ["check-stays-off.sql", "off"] },
];

/** What teardown.sql must refuse: the file that makes the link, and what the refusal names. */
export const LINKS = [["link-restaurant.sql", "memberships"], ["link-business.sql", "(pilot_setup_requests|scope_grants)"],
  ["link-same-key.sql", "a business under a fixed setup key"]];

/** One psql session that stays open. `send` resolves with the lines its SQL printed. */
export function openSession(name, container, guard, start = spawn) {
  const child = start("docker", ["exec", "-i", "-e", `PGAPPNAME=terroir-0182-${name}`, "-e", "PGCLIENTENCODING=UTF8", "-e", `PGOPTIONS=${SESSION_LIMITS}`,
    container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "", pending = null, ended = false, count = 0;
  const settle = (error, value) => {
    if (!pending) return;
    clearTimeout(pending.timer);
    const { done, fail } = pending;
    pending = null;
    if (error) fail(error); else done(value);
  };
  const closed = new Promise((done) => {
    const end = (why) => { ended = true; settle(new Error(`session ${name} ended: ${redact((err || why).trim().slice(0, 2000))}`)); done(); };
    child.on("error", (error) => end(error.message));
    child.on("close", (code) => end(`exit ${code}`));
  });
  child.stdin.on("error", () => {});
  child.stderr.on("data", (chunk) => { err += chunk; });
  child.stdout.on("data", (chunk) => {
    out += chunk;
    const at = pending ? out.indexOf(`${pending.mark}\n`) : -1;
    if (at < 0) return;
    const lines = out.slice(0, at).split("\n").filter(Boolean);
    out = out.slice(at + pending.mark.length + 1);
    settle(null, lines);
  });
  const send = (sql) => new Promise((done, fail) => {
    if (ended || pending) { fail(new Error(`session ${name} is ${ended ? "closed" : "busy"}`)); return; }
    const mark = `__terroir_0182_${name}_${count += 1}__`;
    const timer = setTimeout(() => { settle(new Error(`session ${name} gave no answer in ${STEP_TIMEOUT_MS / 1000} seconds`)); child.kill(); }, STEP_TIMEOUT_MS + 5_000);
    pending = { mark, done, fail, timer };
    child.stdin.write(`${sql}\n\\echo ${mark}\n`);
  });
  const close = async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    await closed;
    clearTimeout(timer);
  };
  return { ready: send(guard), send, close };
}

function expectAnswer(what, lines, wanted) {
  const got = lines.at(-1) ?? "nothing";
  if (got !== wanted) throw new Error(`${what} answered "${got}", expected "${wanted}"`);
}

async function seenWaiting(observer, observe, wanted, second) {
  let settled = false;
  second.then(() => { settled = true; }, () => { settled = true; });
  const until = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < until) {
    if ((await observer.send(observe)).includes(wanted)) return;
    if (settled) throw new Error(`the second session did not wait: never saw "${wanted}"`);
    await sleep(100);
  }
  throw new Error(`never saw "${wanted}" in ${WAIT_TIMEOUT_MS / 1000} seconds`);
}

/** One schedule on a fresh fixture. `open(name)` returns a session; every session is closed on the way out. */
export async function runSchedule(schedule, open, file) {
  const sessions = [];
  const start = async (name) => { const session = open(name); sessions.push(session); await session.ready; return session; };
  try {
    const observer = await start("O");
    await observer.send(file("fixture.sql"));
    const [firstName, firstFile, firstAnswer] = schedule.first;
    const [secondName, secondFile, secondAnswer] = schedule.second;
    const first = await start(firstName);
    const second = await start(secondName);
    expectAnswer(firstFile, await first.send(file(firstFile)), firstAnswer);
    const pending = second.send(file(secondFile));
    pending.catch(() => {}); // reported by the await below, or replaced by an earlier failure
    await seenWaiting(observer, file("observe.sql"), `terroir-0182-${secondName} waits for terroir-0182-${firstName}`, pending);
    await first.send("commit;");
    expectAnswer(secondFile, await pending, secondAnswer);
    await second.send("commit;");
    expectAnswer(schedule.check[0], await observer.send(file(schedule.check[0])), schedule.check[1]);
  } finally {
    for (const session of sessions) await session.close();
  }
}

async function teardown(open, file) {
  const session = open("T");
  try {
    await session.ready;
    expectAnswer("teardown.sql", await session.send(file("teardown.sql")), "left_behind 0");
  } finally {
    await session.close();
  }
}

/** The link and teardown.sql share one transaction, so the refusal, which ends the session, undoes both. */
async function proveRefusal([linkFile, table], open, file) {
  const linked = open("L");
  try {
    await linked.ready;
    expectAnswer(linkFile, await linked.send(file(linkFile)), "linked");
    let refusal = null;
    try { await linked.send(file("teardown.sql")); } catch (error) { refusal = error; }
    if (!refusal) throw new Error(`teardown.sql did not refuse ${linkFile}`);
    if (!new RegExp(`RACE_0182_LINKED_ELSEWHERE: .*${table}`).test(refusal.message)) throw refusal;
  } finally {
    await linked.close();
  }
}

/** The clean-up refuses every foreign link and leaves the fixture whole; then it removes the fixture itself. */
export async function proveRefusals(open, file, log = console.log) {
  await teardown(open, file);
  const observer = open("O");
  try {
    await observer.ready;
    await observer.send(file("fixture.sql"));
    for (const link of LINKS) {
      await proveRefusal(link, open, file);
      expectAnswer("check-whole.sql", await observer.send(file("check-whole.sql")), "fixture whole");
      log(`ok: the clean-up refuses ${link[0]} and deletes nothing`);
    }
  } finally {
    await observer.close();
    await teardown(open, file);
  }
}

/** Every schedule. A failure is reported after its rows are gone; the others still run. */
export async function runSchedules(open, file, log = console.log, schedules = SCHEDULES) {
  await teardown(open, file);
  const failed = [];
  for (const schedule of schedules) {
    try {
      await runSchedule(schedule, open, file);
      log(`ok: ${schedule.name}`);
    } catch (error) {
      failed.push(schedule.name);
      log(`FAILED: ${schedule.name}: ${error.message}`);
    } finally {
      await teardown(open, file);
    }
  }
  if (failed.length > 0) throw new Error(`account race FAILED ${failed.length} of ${schedules.length}: ${failed.join("; ")}`);
  log(`account race ok: ${schedules.length} schedules, 0 rows left behind`);
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.length > 0) throw new Error("usage: node scripts/db/account-race.mjs");
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const release = acquireStackLock({ command: "db:account-race", worktree: REPO_ROOT });
  try {
    candidateStatus();
    const owned = { containers: assertOwnedStack(requireNetworkId()) };
    const systemIdentifier = confirmCluster({ read: stackReaders(owned) });
    assertHistoryMatches(forwardMigrations(resolve(REPO_ROOT, "supabase/migrations")), pinnedQuery(owned));
    const file = (name) => readFileSync(resolve(REPO_ROOT, SCHEDULE_DIR, name), "utf8");
    const open = (name) => openSession(name, owned.containers[DB_CONTAINER].id, clusterGuardSql(systemIdentifier));
    await proveRefusals(open, file);
    await runSchedules(open, file);
  } finally {
    release();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
