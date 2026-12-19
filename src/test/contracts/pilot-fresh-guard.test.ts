// The shared live fixture's guards, with no database: every owner statement and
// every mutating HTTP request re-checks the runner's record first, each owner
// statement carries the cluster check inside its own transaction, and each Auth
// admin write also needs the batch's witness served back through the API. psql
// and the HTTP transport are recording fakes (./fake-stack.harness), so a
// refusal is proven by what was NOT sent.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lockDirFor } from "../../../scripts/db/lock.mjs";
import { OWNED_ENDPOINTS } from "../../../scripts/db/stack.mjs";
import { VERIFICATION_VARIABLE } from "../../../scripts/local/live-verification.mjs";
import { cleanupPilotFreshRun, createPilotFreshFixture } from "../fixtures/pilot-fresh";
import { ownerScript } from "../fixtures/pilot-fresh-sql";
import { fakeStack } from "./fake-stack.harness";
import { CLUSTER, DB, inspectAs, issueAs } from "./verified-run.harness";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "pilot-fresh-guard-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const WITNESS_INSERT = /^INSERT INTO public\.restaurants \(id, name\) VALUES \('f153a000-[^']+', 'Pilot Fresh witness [0-9a-f]{24}'\);$/;

describe("the fixture's guarded operations", () => {
  it("provisions under a witness, binds the record to the verified cluster and removes everything on cleanup", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    expect(stack.posts()).toBe(7);
    expect(stack.log.sql[0]).toMatch(WITNESS_INSERT);
    expect(stack.log.sql[1]).toMatch(/^DELETE FROM public\.restaurants WHERE id = /);
    expect(stack.log.sql[2]).toContain("INSERT INTO public.operating_groups");
    // The witness was read back before the batch and before each of the seven creates.
    expect(stack.log.sent.filter((sent) => sent.method === "GET")).toHaveLength(8);
    const record = fixture.record();
    expect(record.systemIdentifier).toBe(CLUSTER);
    expect(Object.values(record.signupRestaurantIds)).toHaveLength(7);
    expect(fixture.verification()).toMatchObject({ nonce: stack.env[VERIFICATION_VARIABLE], systemIdentifier: CLUSTER });
    expect(await fixture.cleanup()).toEqual({ kind: "removed" });
    expect(stack.deletes()).toHaveLength(7);
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("refuses cleanup once the lock is lost: no owner statement and no Auth deletion run", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    const statements = stack.log.sql.length;
    rmSync(lockDirFor(home), { recursive: true, force: true });
    await expect(fixture.cleanup()).rejects.toThrow(/REFUSING: no verification record under a held stack lock/);
    await expect(fixture.revoke("revoked")).rejects.toThrow(/REFUSING/);
    expect(stack.log.sql).toHaveLength(statements);
    expect(stack.deletes()).toEqual([]);
  });

  it("refuses once the runner's record changed after the fixture was created (identity changed after issuance)", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    const statements = stack.log.sql.length;
    stack.env[VERIFICATION_VARIABLE] = issueAs(home, "7400000000000000002");
    await expect(fixture.revoke("revoked")).rejects.toThrow(/record changed after this suite started/);
    await expect(fixture.cleanup()).rejects.toThrow(/record changed after this suite started/);
    expect(stack.log.sql).toHaveLength(statements);
    expect(stack.deletes()).toEqual([]);
  });

  it("refuses the Auth deletions when a container was replaced after the runner inspected it", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    stack.inspect.current = inspectAs({ [OWNED_ENDPOINTS[1].name]: "id-replaced" });
    await expect(fixture.cleanup()).rejects.toThrow(/is not the container the runner verified/);
    expect(stack.deletes()).toEqual([]);
    expect(stack.db.users.size).toBe(7);
  });

  it("creates no Auth user when a container was replaced before provisioning", async () => {
    const stack = fakeStack(home);
    stack.inspect.current = inspectAs({ [OWNED_ENDPOINTS[0].name]: "id-replaced" });
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/is not the container the runner verified/);
    expect(stack.posts()).toBe(0);
    expect(stack.log.sent.filter((sent) => sent.path.startsWith("/auth/"))).toEqual([]);
  });

  it("stops a batch whose lock is lost after the first create before the next request goes out", async () => {
    const stack = fakeStack(home);
    stack.hooks.created = (n) => { if (n === 1) rmSync(lockDirFor(home), { recursive: true, force: true }); };
    const failure = createPilotFreshFixture(stack.deps);
    await expect(failure).rejects.toThrow(/REFUSING: no verification record under a held stack lock/);
    // The rollback is refused too, and names the user it could not remove.
    await expect(failure).rejects.toThrow(/the rollback was refused .*these Auth user\(s\) may remain: "a1" \(00000000-0000-4000-8000-000000000001\)/);
    expect(stack.posts()).toBe(1);
    expect(stack.deletes()).toEqual([]);
  });

  it("stops a batch whose container is replaced mid-way at the next mutating request, rollback deletions included", async () => {
    const stack = fakeStack(home);
    stack.hooks.created = (n) => {
      if (n === 2) stack.inspect.current = inspectAs({ [OWNED_ENDPOINTS[1].name]: "id-replaced" });
    };
    const failure = createPilotFreshFixture(stack.deps);
    await expect(failure).rejects.toThrow(/^REFUSING: .*is not the container the runner verified/);
    await expect(failure).rejects.toThrow(/these Auth user\(s\) may remain: "a1" \([^)]+\), "a1Cost" \([^)]+\)\.$/);
    expect(stack.posts()).toBe(2);
    expect(stack.deletes()).toEqual([]);
  });

  it("sends no Auth write when the API does not serve the owner session's witness", async () => {
    const stack = fakeStack(home);
    stack.hooks.witnessTampered = true;
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/does not serve the witness .* No Auth write was sent/);
    expect(stack.posts()).toBe(0);
    expect(stack.log.sql).toHaveLength(2);
    expect(stack.log.sql[0]).toMatch(WITNESS_INSERT);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("stops after one create when Auth writes to a database the owner session cannot see, and never deletes there", async () => {
    const stack = fakeStack(home);
    stack.hooks.authElsewhere = true;
    const failure = createPilotFreshFixture(stack.deps);
    await expect(failure).rejects.toThrow(/Auth reported user "a1" created, but the verified database does not hold it/);
    await expect(failure).rejects.toThrow(/"a1" \(00000000-0000-4000-8000-000000000001\) are not in the verified database and were not deleted/);
    expect(stack.posts()).toBe(1);
    expect(stack.deletes()).toEqual([]);
  });

  it("cleans up a persisted run record under the same guards", async () => {
    const stack = fakeStack(home);
    const record = (await createPilotFreshFixture(stack.deps)).record();
    expect(JSON.stringify(record)).not.toMatch(/password|Terroir1-/);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    await expect(cleanupPilotFreshRun(record, stack.deps)).rejects.toThrow(/REFUSING/);
    expect(stack.deletes()).toEqual([]);
  });
});

describe("ownerScript", () => {
  const target = { dbUrl: DB, ownerRole: "postgres", systemIdentifier: CLUSTER };

  it("checks the cluster and the role inside the transaction before the body", () => {
    const script = ownerScript(target, "UPDATE public.x SET y = 1;");
    const at = (text: string) => script.indexOf(text);
    expect(at("BEGIN;")).toBeGreaterThan(-1);
    expect(at("BEGIN;")).toBeLessThan(at("CLUSTER_MISMATCH"));
    expect(at("CLUSTER_MISMATCH")).toBeLessThan(at("OWNER_ROLE_MISMATCH"));
    expect(at("OWNER_ROLE_MISMATCH")).toBeLessThan(at("UPDATE public.x"));
    expect(at("UPDATE public.x")).toBeLessThan(at("COMMIT;"));
    expect(script).toContain(`<> '${CLUSTER}' THEN`);
    expect(ownerScript(target, "select 1;", "read")).toContain("BEGIN READ ONLY;");
  });

  it("refuses a target whose cluster id is not a number", () => {
    expect(() => ownerScript({ ...target, systemIdentifier: "" }, "select 1;")).toThrow(/REFUSING/);
    expect(() => ownerScript({ ...target, systemIdentifier: "1' or '1'='1" }, "select 1;")).toThrow(/REFUSING/);
  });
});
