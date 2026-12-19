// The fixture's cleanup and rollback paths on a recording fake of the stack
// (./fake-stack.harness): signup rows by their exact captured ids, the retained
// ledger, Auth deletions confirmed in the owner session, retries, and the run
// record's checks. No network and no database.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupPilotFreshRun, createPilotFreshFixture, freshId } from "../fixtures/pilot-fresh";
import { fakeStack } from "./fake-stack.harness";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "pilot-fresh-cleanup-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); vi.restoreAllMocks(); });

const userId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const restaurantId = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const isSignupCleanup = (sql: string) => sql.includes("DELETE FROM public.restaurants r\nWHERE (r.id, r.name) IN (");
const isScopeCleanup = (sql: string) => sql.includes("DELETE FROM public.scope_grants");

async function provisioned() {
  const stack = fakeStack(home);
  const fixture = await createPilotFreshFixture(stack.deps);
  stack.log.sql.length = 0;
  stack.log.sent.length = 0;
  return { stack, fixture };
}

describe("fixture cleanup", () => {
  it("removes the signups' exact restaurants first, then the scope rows, then each confirmed user", async () => {
    const { stack, fixture } = await provisioned();
    // Provisioning already stripped the agent's restaurant; six are left.
    expect(stack.db.restaurants.size).toBe(6);
    expect(fixture.record().signupRestaurantIds.a1).toBe(restaurantId(1));
    await expect(fixture.cleanup()).resolves.toEqual({ kind: "removed" });
    const [signup, scope] = stack.log.sql;
    expect(signup.indexOf("DO $record_check$")).toBe(0);
    expect(isSignupCleanup(signup)).toBe(true);
    for (let n = 1; n <= 7; n += 1) expect(signup).toContain(`('${restaurantId(n)}'::uuid, 'Pilot Fresh ${fixture.runId} `);
    expect(scope.indexOf("DO $record_check$")).toBe(0);
    expect(isScopeCleanup(scope)).toBe(true);
    expect(stack.deletes()).toEqual([1, 2, 3, 4, 5, 6, 7].map(userId));
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("still removes the signup rows when the ledger is retained, and keeps the users", async () => {
    const { stack, fixture } = await provisioned();
    stack.hooks.sql = (sql) => { if (isScopeCleanup(sql)) throw new Error("FRESH_LEDGER_RETAINED: rows stay: receipts=1"); };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(fixture.cleanup()).resolves.toMatchObject({ kind: "retained", detail: "FRESH_LEDGER_RETAINED: rows stay: receipts=1" });
    expect(stack.db.restaurants.size).toBe(0);
    expect(stack.db.users.size).toBe(7);
    expect(stack.deletes()).toEqual([]);
  });

  it("attempts every Auth deletion, names each user left, and a rerun finishes only what is left", async () => {
    const { stack, fixture } = await provisioned();
    stack.hooks.deleteStatus = (id) => (id === userId(1) || id === userId(2) ? 500 : 200);
    await expect(fixture.cleanup()).rejects.toThrow(
      `Auth user(s) "a1" (${userId(1)}), "a1Cost" (${userId(2)}); details redacted.`,
    );
    expect(stack.deletes()).toHaveLength(7);
    stack.hooks.deleteStatus = () => 200;
    stack.log.sent.length = 0;
    await expect(fixture.cleanup()).resolves.toEqual({ kind: "removed" });
    // Users already gone count as done: only the two left are asked for again.
    expect(stack.deletes()).toEqual([userId(1), userId(2)]);
    expect(stack.db.users.size).toBe(0);
  });

  it("stops at a failed signup cleanup: no scope cleanup runs after it and the users stay", async () => {
    const { stack, fixture } = await provisioned();
    stack.hooks.sql = (sql) => { if (isSignupCleanup(sql)) throw new Error("FRESH_SIGNUP_CLEANUP_INCOMPLETE: 1 signup row(s)"); };
    await expect(fixture.cleanup()).rejects.toThrow(/^Fresh pilot fixture cleanup stopped: this run's signup rows were not removed, so nothing else was changed/);
    expect(stack.log.sql.filter(isScopeCleanup)).toEqual([]);
    expect(stack.deletes()).toEqual([]);
    expect(stack.db.users.size).toBe(7);
  });

  it("checks the whole record read-only first and changes nothing when it does not match", async () => {
    const { stack, fixture } = await provisioned();
    const record = fixture.record();
    stack.db.users.set(record.authUserIds.a1, "someone-else@example.test");
    await expect(fixture.cleanup()).rejects.toThrow(/^REFUSING: the run record does not match the verified database; nothing was changed\. FRESH_RECORD_MISMATCH: a1: Auth user has another email/);
    expect(stack.log.queries.filter((sql) => sql.startsWith("DO $record_check$"))).toHaveLength(1);
    expect(stack.log.sql).toEqual([]);
    expect(stack.log.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
  });
});

describe("the agent's legacy strip", () => {
  it("removes only the captured signup restaurant and refuses the whole provisioning when it is not there by its name", async () => {
    const stack = fakeStack(home);
    const other = "00000000-0000-4000-9999-000000000001";
    await expect(createPilotFreshFixture({
      ...stack.deps,
      beforeProvisioning: (actors) => {
        // Another restaurant the agent belongs to, and its captured restaurant renamed.
        stack.db.restaurants.set(other, { name: "Someone else's restaurant", member: actors.agent.id });
        stack.db.restaurants.get(restaurantId(7))!.name = "Renamed";
      },
    })).rejects.toThrow(/^AGENT_SIGNUP_MISSING/);
    expect(stack.db.restaurants.get(other)).toEqual(expect.objectContaining({ name: "Someone else's restaurant" }));
  });
});

describe("fixture setup rollback", () => {
  it("after a part-way setup failure, removes only the users created so far and their signup rows", async () => {
    const stack = fakeStack(home);
    stack.hooks.createStatus = (n) => (n === 3 ? 500 : 200);
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/^Fresh pilot fixture Auth creation failed; details redacted\.$/);
    const signup = stack.log.sql.find(isSignupCleanup)!;
    expect(signup).toContain(`'${restaurantId(1)}'::uuid`);
    expect(signup).toContain(`'${restaurantId(2)}'::uuid`);
    expect(signup).not.toContain(restaurantId(3));
    expect(stack.deletes()).toEqual([userId(1), userId(2)]);
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("after a failed provisioning transaction, removes all seven signups and reports a deletion failure next to the setup failure", async () => {
    const stack = fakeStack(home);
    stack.hooks.sql = (sql) => { if (sql.includes("INSERT INTO public.operating_groups")) throw new Error("provisioning failed"); };
    stack.hooks.deleteStatus = (id) => (id === userId(1) ? 500 : 200);
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(
      new RegExp(`^provisioning failed Cleanup after the failed setup also failed: Auth user\\(s\\) "a1" \\(${userId(1)}\\) were not deleted\\.$`),
    );
    expect(stack.deletes()).toHaveLength(7);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("after a part-way setup failure, keeps the users when their signup rows could not be removed", async () => {
    const stack = fakeStack(home);
    stack.hooks.sql = (sql) => {
      if (sql.includes("INSERT INTO public.operating_groups")) throw new Error("provisioning failed");
      if (isSignupCleanup(sql)) throw new Error("FRESH_SIGNUP_CLEANUP_INCOMPLETE");
    };
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/signup rows were not removed \(FRESH_SIGNUP_CLEANUP_INCOMPLETE\)/);
    expect(stack.deletes()).toEqual([]);
  });
});

describe("a persisted run record", () => {
  async function recorded() {
    const { stack, fixture } = await provisioned();
    return { stack, record: JSON.parse(JSON.stringify(fixture.record())) as Record<string, unknown> & ReturnType<typeof fixture.record> };
  }

  function expectNothingChanged(stack: ReturnType<typeof fakeStack>) {
    expect(stack.deletes()).toEqual([]);
    expect(stack.db.users.size).toBe(7);
    expect(stack.db.restaurants.size).toBe(6);
  }

  it("refuses a record of another cluster before any statement", async () => {
    const { stack, record } = await recorded();
    await expect(cleanupPilotFreshRun({ ...record, systemIdentifier: "7400000000000000002" }, stack.deps))
      .rejects.toThrow(/belongs to cluster 7400000000000000002, not the verified cluster 7400000000000000001; nothing was changed/);
    expect(stack.log.sql).toEqual([]);
    expectNothingChanged(stack);
  });

  it("refuses an altered deterministic id before any statement", async () => {
    const { stack, record } = await recorded();
    const altered = structuredClone(record);
    altered.ids.venues.a1 = freshId("someone-else", "venue-a1");
    await expect(cleanupPilotFreshRun(altered, stack.deps)).rejects.toThrow(/holds ids that its run id does not produce/);
    expect(stack.log.sql).toEqual([]);
    expectNothingChanged(stack);
  });

  it("refuses an extra key, at the top or inside", async () => {
    const { stack, record } = await recorded();
    await expect(cleanupPilotFreshRun({ ...record, note: "x" }, stack.deps)).rejects.toThrow(/has keys \[.*note.*\] at the top level/);
    const nested = structuredClone(record);
    (nested.authUserIds as Record<string, string>).extra = userId(9);
    await expect(cleanupPilotFreshRun(nested, stack.deps)).rejects.toThrow(/at authUserIds/);
    expect(stack.log.sql).toEqual([]);
    expectNothingChanged(stack);
  });

  it("refuses with nothing changed when a recorded user id holds another Auth identity", async () => {
    const { stack, record } = await recorded();
    stack.db.users.set(userId(3), "someone@example.test");
    await expect(cleanupPilotFreshRun(record, stack.deps))
      .rejects.toThrow(/REFUSING: the run record does not match the verified database; nothing was changed\. FRESH_RECORD_MISMATCH: a2: Auth user has another email/);
    // The check ran read-only; no write transaction was even started.
    expect(stack.log.sql).toHaveLength(0);
    expectNothingChanged(stack);
  });

  it("cleans up from the record and treats a second cleanup of the same record as done", async () => {
    const { stack, record } = await recorded();
    await expect(cleanupPilotFreshRun(record, stack.deps)).resolves.toEqual({ kind: "removed" });
    stack.log.sent.length = 0;
    await expect(cleanupPilotFreshRun(record, stack.deps)).resolves.toEqual({ kind: "removed" });
    expect(stack.deletes()).toEqual([]);
  });
});
