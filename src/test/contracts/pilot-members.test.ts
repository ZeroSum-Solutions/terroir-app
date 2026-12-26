// The member accounts of the shared live fixture, with no database: psql and Auth are the recording fakes of
// ./fake-stack.harness. The live suite beside the fixture makes and removes them against 0198. It joins nobody, because a
// join can't be taken back, so the first journey of a connected lane is what runs `join` against 0199.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createPilotMembers } from "../fixtures/pilot-fresh";
import { fakeStack } from "./fake-stack.harness";

const TENANT = "00000000-0000-4000-8000-0000000000aa";
const MEMBER = "00000000-0000-4000-8000-0000000000bb";
let home: string;
let stack: ReturnType<typeof fakeStack>;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pilot-members-"));
  stack = fakeStack(home);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** How many accounts, announcements and restaurants are there. */
const left = () => [stack.db.users.size, stack.db.announced.size, stack.db.restaurants.size];

it("announces three accounts before Auth makes them, so none gets a restaurant, and removes all of it", async () => {
  const announced: number[] = [];
  stack.hooks.created = () => { announced.push(stack.db.announced.size); };
  const members = await createPilotMembers(stack.deps);
  expect(announced).toEqual([3, 3, 3]);
  expect(left()).toEqual([3, 3, 0]);
  const ids = Object.values(members.accounts).map(({ id }) => id);
  expect([...stack.db.users.keys()]).toEqual(ids);
  expect([...stack.db.marks]).toEqual(ids.map((id) => [id, { terroir_member: true }]));
  expect(await members.cleanup()).toEqual({ kind: "removed" });
  expect(left()).toEqual([0, 0, 0]);
});

/** What the database answers to `join_terroir`: it joins whoever the token names. */
const joinTerroir = () => vi.fn((_name: string, args: Record<string, unknown>, caller?: string) => {
  stack.db.joined.add(caller ?? "nobody");
  return { version: 1, kind: "join", outcome: "joined", replayed: false, tenantId: TENANT,
    profile: { memberId: MEMBER, handle: args.p_handle, displayName: args.p_display_name, audience: "followers", profileVersion: 1 } };
});

it("joins with the port's own rules, and then keeps whoever joined and removes the rest", async () => {
  const members = await createPilotMembers(stack.deps);
  const { id } = members.accounts.m2;
  const joining = stack.hooks.rpc = joinTerroir();
  const { tenantId, profile } = await members.join("m2");
  expect([tenantId, profile.memberId]).toEqual([TENANT, MEMBER]);
  expect(joining.mock.calls).toEqual([["join_terroir", expect.objectContaining({ p_old_enough: true, p_age_version: "age-1", p_agreed: true, p_consent_version: "membership-test-1" }), id]]);
  expect(await members.cleanup()).toEqual({ kind: "retained", detail: expect.stringMatching(/^FRESH_MEMBERS_RETAINED: m2 of run /) as string });
  expect([[...stack.db.users.keys()], [...stack.db.announced]]).toEqual([[id], [id]]);
});

it("leaves no announcement when Auth is refused before the first account", async () => {
  stack.hooks.witnessTampered = true;
  await expect(createPilotMembers(stack.deps)).rejects.toThrow(/^REFUSING: the API at (?!.*Cleanup)/);
  expect(left()).toEqual([0, 0, 0]);
});

it("names the run and its accounts when the clean-up after a failed setup is refused too", async () => {
  stack.hooks.created = () => { stack.hooks.witnessTampered = true; };
  await expect(createPilotMembers(stack.deps)).rejects.toThrow(/Cleanup after the failed setup also failed: .* Of run \S+, the account or the announcement of "m1" \([0-9a-f-]{36}\)/);
  expect(stack.db.announced.size).toBe(3);
});

it("waits for a join that has begun, keeps that person, and lets nobody join after it", async () => {
  const members = await createPilotMembers(stack.deps);
  stack.hooks.rpc = joinTerroir();
  const joining = members.join("m1");
  expect(await members.cleanup()).toMatchObject({ kind: "retained" });
  expect((await joining).tenantId).toBe(TENANT);
  await expect(members.join("m2")).rejects.toThrow("the clean-up of run");
  expect(left()).toEqual([1, 1, 0]);
});

it("counts a join whose answer was lost, once the database lets go of its lock", async () => {
  const members = await createPilotMembers(stack.deps);
  const settle = /^DO \$settle\$ BEGIN PERFORM pg_catalog\.pg_advisory_xact_lock\(pg_catalog\.hashtextextended\('pilot_setup:' \|\| id::text, 175\)\)/;
  stack.hooks.sql = (sql) => { if (settle.test(sql)) stack.db.joined.add(members.accounts.m3.id); };
  expect(await members.cleanup()).toMatchObject({ kind: "retained" });
  expect(left()).toEqual([1, 1, 0]);
});

it("takes back what it made when a later account fails", async () => {
  stack.hooks.createStatus = (n) => (n === 3 ? 500 : 200);
  await expect(createPilotMembers(stack.deps)).rejects.toThrow("Member fixture Auth creation failed");
  expect(left()).toEqual([0, 0, 0]);
});

it("keeps the announcement of an account that is still there and no other, says so, and can clean up again", async () => {
  const members = await createPilotMembers(stack.deps);
  const { id } = members.accounts.m1;
  stack.hooks.deleteStatus = (user) => (user === id ? 500 : 200);
  await expect(members.cleanup()).rejects.toThrow(`of run ${members.runId} failed to delete "m1" (${id}): each account and its announcement remain`);
  expect([[...stack.db.users.keys()], [...stack.db.announced]]).toEqual([[id], [id]]);
  expect(stack.log.sql.at(-1)).toMatch(/ AND NOT EXISTS \(SELECT 1 FROM auth\.users u WHERE u\.id = a\.account_id\);$/);
  stack.hooks.deleteStatus = () => 200;
  expect(await members.cleanup()).toEqual({ kind: "removed" });
  expect(left()).toEqual([0, 0, 0]);
});
