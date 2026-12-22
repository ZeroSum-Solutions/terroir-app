// `pnpm demo:restaurant`, with no database: its arguments, its record file, its order
// and the plan it follows. The writes themselves run only against the local stack.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { REPO_ROOT } from "../../../scripts/local/candidate-target.mjs";
import { DEMO_DELIVERIES, DEMO_PEOPLE, DEMO_RESTAURANT, DEMO_SERVICE, DEMO_WINES, demoTotals } from "../../../scripts/local/demo-restaurant-data";
import { DEMO_KIND, DEMO_PEOPLE as RECORDED_PEOPLE, assertNoDemo, demoEmail, demoPath, readDemoRecord } from "../../../scripts/local/demo-restaurant-files.mjs";
import { parseDemoArgs, runDemo } from "../../../scripts/local/demo-restaurant.mjs";
import { wineLineSchema } from "../../domains/setup/onboarding-contract";
import { runBounded } from "../bounded-child";

const RUN = "0123456789ab";
const record = (patch: object = {}) => ({ kind: DEMO_KIND, state: "pending", run: RUN, systemIdentifier: "7400000000000000001",
  people: DEMO_PEOPLE.map((person) => ({ person, email: demoEmail(person, RUN), password: "synthetic" })), ...patch });

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "demo-restaurant-")); mkdirSync(join(home, ".cache/terroir-rebuild"), { recursive: true }); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe("the command", () => {
  it("takes one word: provision or retire", () => {
    expect(parseDemoArgs(["provision"])).toBe("provision"); expect(parseDemoArgs(["retire"])).toBe("retire");
    for (const argv of [[], ["cleanup"], ["provision", "--force"]]) expect(() => parseDemoArgs(argv)).toThrow(/usage/);
  });

  it("verifies the local stack before the step, and never runs the step when that fails", () => {
    const calls: string[] = [];
    const step = (action: string, _owned: unknown, marker: string) => { calls.push(`${action}@${marker}`); };
    runDemo({ action: "provision", owned: {} as never, verify: (() => { calls.push("verify"); return { marker: "/marker" }; }) as never, step });
    expect(calls).toEqual(["verify", "provision@/marker"]);
    expect(() => runDemo({ action: "provision", owned: {} as never, verify: (() => { throw new Error("not the local stack"); }) as never, step })).toThrow(/not the local stack/);
    expect(calls).toHaveLength(2);
  });

  // Both refusals come before the stack lock; the bound is the floor for short children (src/test/bounded-child.ts).
  it("refuses a second demo, and a retire with nothing recorded, before it takes the lock", () => {
    const run = (action: string) => runBounded(process.execPath, ["scripts/local/demo-restaurant.mjs", action], 8_000, {
      cwd: REPO_ROOT, env: { HOME: home, PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv,
    });
    const retire = run("retire"); expect(retire.status).toBe(1); expect(retire.stderr).toMatch(/no demo restaurant is recorded/);
    writeFileSync(demoPath(home), "{}");
    const provision = run("provision"); expect(provision.status).toBe(1); expect(provision.stderr).toMatch(/already recorded/);
    expect(existsSync(join(home, ".cache/terroir-rebuild/db.lock"))).toBe(false);
  });
});

describe("the record file", () => {
  it("reads only a record this command wrote, with exactly its own made-up addresses", () => {
    const path = demoPath(home);
    expect(() => assertNoDemo(path)).not.toThrow();
    writeFileSync(path, JSON.stringify(record()));
    expect(() => assertNoDemo(path)).toThrow(/already recorded/); expect(readDemoRecord(path)).toMatchObject({ run: RUN });
    const people = record().people;
    for (const patch of [{ kind: "other" }, { state: "done" }, { run: "../x" }, { people: people.slice(1) },
      { people: people.map((login, index) => index ? login : { ...login, email: "someone-else@example.test" }) }]) {
      writeFileSync(path, JSON.stringify(record(patch)));
      expect(() => readDemoRecord(path), JSON.stringify(patch)).toThrow(/is not a record written by/);
    }
    writeFileSync(path, "{"); expect(() => readDemoRecord(path)).toThrow(/unreadable/);
    expect(() => demoPath("relative")).toThrow(/absolute/);
  });
});

describe("the plan", () => {
  it("names the same people in both files, and only wines and places it has", () => {
    expect([...DEMO_PEOPLE]).toEqual(RECORDED_PEOPLE);
    const keys = DEMO_WINES.map((wine) => wine.key); expect(new Set(keys).size).toBe(keys.length);
    for (const wine of DEMO_WINES) expect(wineLineSchema.safeParse(wine.line).success, wine.key).toBe(true);
    const lines = DEMO_DELIVERIES.flatMap((delivery) => delivery.lines);
    expect(lines.map((line) => line.wine).sort()).toEqual([...keys].sort());
    for (const line of lines) if (line.putAway) expect(DEMO_RESTAURANT.places).toContain(line.putAway);
  });

  it("never opens more than it received or pours more than a bottle holds, and closes only an empty one", () => {
    const received = new Map(DEMO_DELIVERIES.flatMap((delivery) => delivery.lines).map((line) => [line.wine, line.bottles]));
    for (const plan of DEMO_SERVICE) {
      received.set(plan.wine, (received.get(plan.wine) ?? 0) - 1); expect(received.get(plan.wine), plan.wine).toBeGreaterThanOrEqual(0);
      let left = DEMO_WINES.find((wine) => wine.key === plan.wine)!.line.volumeMl, last = 0;
      for (const step of plan.steps) {
        if (step.kind === "close") expect(left, plan.wine).toBe(0);
        else if (step.kind === "undo") { expect(last, plan.wine).toBeGreaterThan(0); left += last; last = 0; }
        else { left -= step.ml; last = step.ml; expect(left, plan.wine).toBeGreaterThanOrEqual(0); }
      }
    }
    expect(demoTotals()).toEqual({ received: 119, opened: 9, sealed: 110, remaining: [0, 450, 440, 600, 450, 300, 570, 675, 300] });
  });
});
