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
  expect(await members.cleanup()).toEqual({ kind: "retained", detail: expect.stringMatching(/^FRESH_MEMBERS_RETAINED: of run \S+, m2 joined; age/) as string });
  expect([[...stack.db.users.keys()], [...stack.db.announced]]).toEqual([[id], [id]]);
});

it("leaves no announcement when Auth is refused before the first account", async () => {
  stack.hooks.witnessTampered = true;
  await expect(createPilotMembers(stack.deps)).rejects.toThrow(/^REFUSING: the API at (?!.*Cleanup)/);
  expect(left()).toEqual([0, 0, 0]);
});

it("takes back what it made when a later account fails", async () => {
  stack.hooks.createStatus = (n) => (n === 3 ? 500 : 200);
  await expect(createPilotMembers(stack.deps)).rejects.toThrow("Member fixture Auth creation failed");
  expect(left()).toEqual([0, 0, 0]);
  expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("retained")); // The third was never made, so it can't have joined.
});

/** The statement that removes the accounts. */
const REMOVES = "DELETE FROM auth.users u";

it("names the run and its accounts when the clean-up after a failed setup is refused too", async () => {
  stack.hooks.createStatus = () => 500;
  stack.hooks.sql = (sql) => { if (sql.includes(REMOVES)) throw new Error("no database"); };
  await expect(createPilotMembers(stack.deps)).rejects.toThrow(
    /^Member fixture Auth creation failed for "m1" \([0-9a-f-]{36}\) of run \S+; .* also failed: Member fixture cleanup of run \S+ did not finish for "m1" \([0-9a-f-]{36}\), "m2" .* no database$/);
  expect(stack.db.announced.size).toBe(3);
});

const OTHER = "00000000-0000-4000-8000-0000000000cc";
it("names an account that Auth makes under an id of its own, and says that it and its restaurant are left", async () => {
  stack.hooks.otherId = OTHER;
  await expect(createPilotMembers(stack.deps)).rejects.toThrow(new RegExp(`under another id, ${OTHER}, .* It left account ${OTHER}, restaurant [0-9a-f-]{36}\\.`));
  expect(left()).toEqual([1, 0, 1]);
});

it("says what is left when Auth finishes an account late, every time it is asked", async () => {
  const members = await createPilotMembers(stack.deps);
  const { id, email } = members.accounts.m1;
  expect(await members.cleanup()).toEqual({ kind: "removed" });
  await stack.deps.fetch?.("http://127.0.0.1:58321/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ id, email }) });
  const said = new RegExp(`cleanup of run ${members.runId} did not finish .* It left account ${id}, restaurant [0-9a-f-]{36}\\.$`);
  await expect(members.cleanup()).rejects.toThrow(said);
  await expect(members.cleanup()).rejects.toThrow(said);
  expect(left()).toEqual([1, 0, 1]);
});

it("says so when an account has another email by now, or when only an announcement is left, and who joined", async () => {
  const members = await createPilotMembers(stack.deps);
  const { m1: { id, email }, m2, m3 } = members.accounts;
  stack.db.joined.add(m3.id);
  stack.db.users.set(id, "moved@example.test");
  stack.hooks.query = () => { stack.db.announced.add(m2.id); };
  await expect(members.cleanup()).rejects.toThrow(`left account ${id}, announcement ${id}, announcement ${m2.id}. And m3 joined.`);
  stack.db.users.set(id, email);
  stack.hooks.query = () => undefined;
  expect(await members.cleanup()).toMatchObject({ kind: "retained" });
  expect([[...stack.db.users.keys()], [...stack.db.announced]]).toEqual([[m3.id], [m3.id]]);
});

it("never says removed about somebody who joined, also when a test deletes their account before or between clean-ups", async () => {
  const members = await createPilotMembers(stack.deps);
  stack.hooks.rpc = joinTerroir();
  await members.join("m1");
  await members.join("m2");
  const remove = (name: "m1" | "m2") => stack.deps.fetch?.(`http://127.0.0.1:58321/auth/v1/admin/users/${members.accounts[name].id}`, { method: "DELETE" });
  const said = { kind: "retained", detail: expect.stringMatching(/, m1, whose account was already gone, may have joined; m2 joined; age/) as string };
  await remove("m1");
  expect(await members.cleanup()).toEqual(said);
  await remove("m2");
  expect(await members.cleanup()).toEqual(said);
  expect(left()).toEqual([0, 0, 0]);
});

it.each([[true], [false]])("says only what is true in the clean-up after one whose last look failed (somebody joined: %s)", async (joined) => {
  const members = await createPilotMembers(stack.deps);
  const { m1 } = members.accounts;
  if (joined) stack.db.joined.add(m1.id);
  stack.hooks.query = (sql) => { if (sql.startsWith("SELECT 'actor'")) throw new Error("no database"); };
  await expect(members.cleanup()).rejects.toThrow(/did not finish .* no database$/);
  stack.hooks.query = () => undefined;
  if (joined) await stack.deps.fetch?.(`http://127.0.0.1:58321/auth/v1/admin/users/${m1.id}`, { method: "DELETE" });
  const said = { kind: "retained", detail: expect.stringMatching(/^FRESH_MEMBERS_RETAINED: of run \S+, m1, whose account was already gone, may have joined; age/) as string };
  expect(await members.cleanup()).toEqual(joined ? said : { kind: "removed" });
});

it("waits for a join that has begun, keeps that person, and lets nobody join after it", async () => {
  const members = await createPilotMembers(stack.deps);
  stack.hooks.rpc = joinTerroir();
  const joining = members.join("m1");
  expect(await members.cleanup()).toMatchObject({ kind: "retained" });
  expect((await joining).tenantId).toBe(TENANT);
  await expect(members.join("m2")).rejects.toThrow(`the clean-up of run ${members.runId} has begun`);
  expect(left()).toEqual([1, 1, 0]);
});

it("looks last at the actors, accounts, restaurants and announcements of all three, by id and by email", async () => {
  const members = await createPilotMembers(stack.deps);
  const all = Object.values(members.accounts);
  await members.cleanup();
  expect(stack.log.queries.at(-1)?.replaceAll(all.map(({ id }) => `'${id}'::uuid`).join(", "), "IDS").replaceAll(all.map(({ email }) => `'${email}'`).join(", "), "EMAILS").split("\n")).toEqual([
    "SELECT 'actor', a.auth_user_id FROM public.actors a WHERE a.auth_user_id IN (IDS)",
    "UNION ALL SELECT 'account', u.id FROM auth.users u WHERE u.id IN (IDS) OR u.email IN (EMAILS)",
    "UNION ALL SELECT 'restaurant', m.restaurant_id FROM public.memberships m JOIN auth.users u ON u.id = m.user_id WHERE u.id IN (IDS) OR u.email IN (EMAILS)",
    "UNION ALL SELECT 'announcement', a.account_id FROM member_internal.accounts a WHERE a.account_id IN (IDS)",
  ]);
});

it("locks all three accounts in the transaction that removes them, so a join that came first is kept", async () => {
  const members = await createPilotMembers(stack.deps);
  const ids = Object.values(members.accounts).map(({ id }) => id);
  stack.hooks.sql = (sql) => {
    const [lock, remove, announcements, ...rest] = sql.split(/;\s*/);
    if (!remove?.startsWith(REMOVES)) return;
    expect(lock).toMatch(/^SELECT 1 FROM auth\.users u WHERE u\.id IN \([^)]+\) FOR UPDATE$/);
    for (const id of ids) for (const statement of [lock, remove, announcements]) expect(statement).toContain(`'${id}'::uuid`);
    expect(remove).toMatch(/ AND NOT EXISTS \(SELECT 1 FROM public\.actors a WHERE a\.auth_user_id = u\.id\)\s+AND NOT EXISTS \(SELECT 1 FROM public\.memberships m WHERE m\.user_id = u\.id\)$/);
    expect(announcements).toMatch(/^DELETE FROM member_internal\.accounts a WHERE [^;]+ AND NOT EXISTS \(SELECT 1 FROM auth\.users u WHERE u\.id = a\.account_id\)$/);
    expect(rest).toEqual([""]);
    stack.db.joined.add(ids[2]);
  };
  expect(await members.cleanup()).toEqual({ kind: "retained", detail: expect.stringMatching(/^FRESH_MEMBERS_RETAINED: of run \S+, m3 joined; age/) as string });
  expect([[...stack.db.users.keys()], [...stack.db.announced]]).toEqual([[ids[2]], [ids[2]]]);
});
