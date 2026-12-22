// The two steps of `pnpm demo:restaurant` on the recording fake of the stack
// (./fake-stack.harness): what a failed provision or retire leaves behind. The full
// restaurant is only ever written against the local stack.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeExclusive } from "../../../scripts/local/agent-viewer-files.mjs";
import { DEMO_KIND, DEMO_PEOPLE, demoEmail, demoPath, readDemoRecord } from "../../../scripts/local/demo-restaurant-files.mjs";
import { provisionDemo, retireDemo } from "../../../scripts/local/demo-restaurant-steps";
import { fakeStack } from "./fake-stack.harness";
import { CLUSTER } from "./verified-run.harness";

const RUN = "0123456789ab";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BUSINESS = id(901);
const OWNER = demoEmail("owner", RUN);

let home: string;
let path: string;
let stack: ReturnType<typeof fakeStack>;
let printed: string[];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "demo-steps-"));
  mkdirSync(join(home, ".cache/terroir-rebuild"), { recursive: true });
  path = demoPath(home);
  stack = fakeStack(home);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => { printed.push(line); });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); vi.restoreAllMocks(); });

/** A finished demo: four accounts, a record, and one restaurant with the owner and three staff. */
function finished(systemIdentifier = CLUSTER) {
  const people = DEMO_PEOPLE.map((person, index) => {
    stack.db.users.set(id(index + 1), demoEmail(person, RUN));
    return { person, email: demoEmail(person, RUN), password: `synthetic-${person}` };
  });
  writeExclusive(path, { kind: DEMO_KIND, state: "complete", run: RUN, systemIdentifier, people, witnesses: [] });
  const access = new Set(["manager", "receiver", "server"]);
  stack.hooks.rpc = (name, args) => {
    if (name === "pilot_setup_status") return { version: 1, actor: "active", owned: [{ businessId: BUSINESS, businessName: "Larkfield House", venues: [] }], otherAccess: false };
    const member = (person: string, index: number) => ({
      grantId: id(500 + index), email: demoEmail(person, RUN), role: person, scope: person === "owner" ? "business" : "venue",
      venueId: person === "owner" ? null : id(902), venueName: person === "owner" ? null : "Dining room", self: person === "owner", disabled: false, grantedAt: "2026-12-01T00:00:00Z",
    });
    const members = DEMO_PEOPLE.map(member).filter((item) => item.self || access.has(item.role));
    if (name === "pilot_team_list") return { version: 1, businessId: BUSINESS, venues: [{ venueId: id(902), venueName: "Dining room" }], members };
    if (name === "pilot_team_revoke") {
      access.delete(DEMO_PEOPLE[Number(String(args.p_grant_id).slice(-3)) - 500]);
      return { version: 1, kind: "team_revoke", businessId: BUSINESS, grantId: args.p_grant_id, outcome: "revoked" };
    }
    return undefined;
  };
  return access;
}

describe("retire", () => {
  it("takes the staff access away, blocks all four accounts with the owner last, and removes the record", async () => {
    const access = finished();
    const blocked: string[] = [];
    stack.hooks.updateStatus = (email) => { blocked.push(email); expect(access.size).toBe(0); return 200; };
    await retireDemo(path, stack.deps);
    expect(blocked).toHaveLength(4); expect(blocked[3]).toBe(OWNER);
    expect(stack.db.banned.size).toBe(4);
    expect(existsSync(path)).toBe(false);
    expect([...stack.db.users.values()].filter((email) => email.includes("witness"))).toEqual([]);
  });

  it("changes nothing and keeps the record when the owner cannot sign in", async () => {
    const access = finished();
    stack.hooks.signInStatus = (email) => (email === OWNER ? 503 : 200);
    await expect(retireDemo(path, stack.deps)).rejects.toThrow(/could not sign in, so the staff access was not taken away; nothing was changed/);
    expect(access.size).toBe(3); expect(stack.db.banned.size).toBe(0); expect(existsSync(path)).toBe(true);
    stack.hooks.signInStatus = () => 200;
    await retireDemo(path, stack.deps);
    expect(access.size).toBe(0); expect(stack.db.banned.size).toBe(4); expect(existsSync(path)).toBe(false);
  });

  it("can be run again after it blocked only some of the accounts", async () => {
    finished();
    stack.hooks.updateStatus = (email) => (email === demoEmail("server", RUN) ? 500 : 200);
    await expect(retireDemo(path, stack.deps)).rejects.toThrow(/was not blocked; the record stays/);
    expect(existsSync(path)).toBe(true); expect(stack.db.banned.size).toBe(2);
    stack.hooks.updateStatus = () => 200;
    await retireDemo(path, stack.deps);
    expect(stack.db.banned.size).toBe(4); expect(existsSync(path)).toBe(false);
  });

  it("keeps the record and blocks nothing when Auth does not use the verified database", async () => {
    const access = finished();
    stack.hooks.authElsewhere = true;
    await expect(retireDemo(path, stack.deps)).rejects.toThrow(/does not use the verified database/);
    expect(existsSync(path)).toBe(true); expect(access.size).toBe(3); expect(stack.db.banned.size).toBe(0);
  });

  it("only removes the record of an earlier local database", async () => {
    const access = finished("7400000000000000002");
    await retireDemo(path, stack.deps);
    expect(existsSync(path)).toBe(false); expect(access.size).toBe(3); expect(stack.db.banned.size).toBe(0);
    expect(stack.log.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
  });
});

describe("provision", () => {
  it("retires itself when it fails part way, and says no password", async () => {
    stack.hooks.rpc = (name) => (name === "pilot_setup_status" ? { version: 1, actor: "none", owned: [], otherAccess: false } : undefined);
    let recorded = "";
    stack.hooks.created = (n) => { if (n === 1) recorded = readFileSync(path, "utf8"); };
    const failure = await provisionDemo(path, stack.deps).then(() => null, (error: Error) => error);
    expect(failure?.message).toMatch(/The unfinished demo was retired, so none of its sign-ins work/);
    expect(stack.db.users.size).toBe(4); expect(stack.db.banned.size).toBe(4); expect(existsSync(path)).toBe(false);
    const { people } = JSON.parse(recorded) as { people: { password: string }[] };
    expect(people).toHaveLength(4);
    for (const { password } of people) expect(`${failure?.message}\n${printed.join("\n")}`).not.toContain(password);
  });

  it("keeps the record when it cannot retire itself", async () => {
    stack.hooks.createStatus = (n) => (n === 3 ? 500 : 200);
    stack.hooks.updateStatus = () => 500;
    stack.hooks.rpc = (name) => (name === "pilot_setup_status" ? { version: 1, actor: "none", owned: [], otherAccess: false } : undefined);
    await expect(provisionDemo(path, stack.deps)).rejects.toThrow(/the demo receiver account was not made\. The unfinished demo could not be cleared .*run: pnpm demo:restaurant retire/);
    expect(readDemoRecord(path)).toMatchObject({ state: "pending" });
  });

  it("makes no account when Auth does not use the verified database", async () => {
    stack.hooks.authElsewhere = true;
    await expect(provisionDemo(path, stack.deps)).rejects.toThrow(/does not use the verified database/);
    expect(stack.log.sent.filter((sent) => sent.method === "POST" && sent.path === "/auth/v1/admin/users")).toEqual([]);
  });

  it("never touches a demo that is already recorded", async () => {
    finished();
    await expect(provisionDemo(path, stack.deps)).rejects.toThrow(/EEXIST/);
    expect(stack.db.banned.size).toBe(0); expect(readDemoRecord(path)).toMatchObject({ state: "complete" });
  });
});
