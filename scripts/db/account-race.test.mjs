// node --test scripts/db/account-race.test.mjs — stand-in sessions; no Docker, no database.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { REPO_ROOT } from "../local/candidate-target.mjs";
import { LINKS, SCHEDULES, SCHEDULE_DIR, proveRefusals, runSchedules } from "./account-race.mjs";

const quiet = () => {};
const file = (name) => name;

/** Sessions that answer each file as `answers` says; the second one stays pending until `commit;` when `waits`. */
function stand(schedule, { waits = true, answers = {} } = {}) {
  const calls = [];
  let release = quiet;
  const expected = { "teardown.sql": "left_behind 0", [schedule.first[1]]: schedule.first[2], [schedule.second[1]]: schedule.second[2], [schedule.check[0]]: schedule.check[1], ...answers };
  const seen = `terroir-0182-${schedule.second[0]} waits for terroir-0182-${schedule.first[0]}`;
  const open = (name) => ({
    ready: Promise.resolve([]),
    close: async () => { calls.push(`close ${name}`); },
    send: async (sql) => {
      calls.push(`${name} ${sql}`);
      if (sql === "observe.sql") return waits ? [seen] : [];
      if (sql === "commit;") release();
      if (sql === schedule.second[1] && waits) await new Promise((done) => { release = done; });
      return [expected[sql] ?? ""];
    },
  });
  return { open, calls };
}

test("every schedule names files that exist, and each pair runs in both orders", () => {
  for (const { first, second, check } of SCHEDULES) {
    for (const name of [first[1], second[1], check[0]]) assert.ok(existsSync(join(REPO_ROOT, SCHEDULE_DIR, name)), name);
    assert.ok(SCHEDULES.some((other) => other.first[1] === second[1] && other.second[1] === first[1]), `${first[1]} and ${second[1]}`);
  }
});

test("a schedule passes only after the wait was seen, and removes its rows", async () => {
  for (const schedule of SCHEDULES) {
    const { open, calls } = stand(schedule);
    await runSchedules(open, file, quiet, [schedule]);
    assert.ok(calls.indexOf("O observe.sql") < calls.indexOf(`${schedule.first[0]} commit;`));
    assert.deepEqual([calls[0], calls.at(-2)], ["T teardown.sql", "T teardown.sql"]);
  }
});

test("a second session that does not wait fails the run, and its rows are still removed", async () => {
  const { open, calls } = stand(SCHEDULES[1], { waits: false });
  await assert.rejects(runSchedules(open, file, quiet, [SCHEDULES[1]]), /account race FAILED 1 of 1/);
  assert.equal(calls.at(-2), "T teardown.sql");
  assert.ok(calls.includes("close C") && calls.includes("close D") && calls.includes("close O"));
});

test("a wrong answer or a row left behind fails the run", async () => {
  const wrong = stand(SCHEDULES[0], { answers: { "create-own.sql": "accepted" } });
  await assert.rejects(runSchedules(wrong.open, file, quiet, [SCHEDULES[0]]), /account race FAILED/);
  const left = stand(SCHEDULES[0], { answers: { "teardown.sql": "left_behind 2" } });
  await assert.rejects(runSchedules(left.open, file, quiet, [SCHEDULES[0]]), /left_behind 2/);
});

/** Sessions for the refusal check: teardown.sql fails with `error` in session L, and answers in session T. */
function linkStand({ error = "ERROR:  RACE_0182_LINKED_ELSEWHERE: 1 row(s) of memberships.user_id, scope_grants.actor_id, a business under a fixed setup key", whole = "fixture whole" } = {}) {
  const calls = [];
  const open = (name) => ({
    ready: Promise.resolve([]),
    close: async () => { calls.push(`close ${name}`); },
    send: async (sql) => {
      calls.push(`${name} ${sql}`);
      if (sql === "teardown.sql" && name === "L" && error) throw new Error(error);
      return [{ "teardown.sql": "left_behind 0", "check-whole.sql": whole }[sql] ?? "linked"];
    },
  });
  return { open, calls };
}

test("the clean-up must refuse each foreign link and leave the fixture whole", async () => {
  for (const [name] of LINKS) assert.ok(existsSync(join(REPO_ROOT, SCHEDULE_DIR, name)), name);
  const { open, calls } = linkStand();
  await proveRefusals(open, file, quiet);
  assert.deepEqual([calls[0], calls.at(-2)], ["T teardown.sql", "T teardown.sql"]);
  assert.equal(calls.filter((call) => call === "O check-whole.sql").length, LINKS.length);
});

test("a clean-up that accepts a foreign link, stops for another reason or deletes something fails the run", async () => {
  await assert.rejects(proveRefusals(linkStand({ error: null }).open, file, quiet), /did not refuse/);
  await assert.rejects(proveRefusals(linkStand({ error: "ERROR:  permission denied" }).open, file, quiet), /permission denied/);
  await assert.rejects(proveRefusals(linkStand({ whole: "gone" }).open, file, quiet), /check-whole\.sql answered "gone"/);
});
