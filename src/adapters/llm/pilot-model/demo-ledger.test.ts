// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isLedgerPathAllowed, openDemoLedger } from "./demo-ledger";

const FRESH = JSON.stringify({ version: 1, settledMicro: 0, pending: {} });
let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "demo-ledger-unit-"));
  path = join(dir, "ledger.json");
  writeFileSync(path, FRESH);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const settled = () => (JSON.parse(readFileSync(path, "utf8")) as { settledMicro: number }).settledMicro;
const oldLock = (content: string) => {
  writeFileSync(`${path}.lock`, content);
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(`${path}.lock`, longAgo, longAgo);
};

describe("the spend ledger's lock", () => {
  it("never takes a lock from a holder whose process is alive, however old, and refuses instead", async () => {
    oldLock(`${process.pid}:someone-else`);
    expect(await openDemoLedger(path)!.reserve(1000)).toBeNull();
    expect(readFileSync(`${path}.lock`, "utf8")).toBe(`${process.pid}:someone-else`);
  }, 15_000);

  it("clears a lock whose holder is gone, and one that was never filled in", async () => {
    oldLock("99999999:gone");
    expect(await openDemoLedger(path)!.reserve(1000)).not.toBeNull();
    oldLock("");
    expect(await openDemoLedger(path)!.reserve(1000)).not.toBeNull();
    expect(existsSync(`${path}.lock`)).toBe(false);
  });
});

describe("settling", () => {
  it.each([["a negative value", -5], ["not a number", Number.NaN], ["a fraction", 1.5], ["beyond a safe integer", 2 ** 60]])("keeps the whole reservation for %s", async (_name, actual) => {
    const ledger = openDemoLedger(path)!;
    const id = (await ledger.reserve(5000))!;
    await ledger.settle(id, actual);
    expect(settled()).toBe(5000);
    expect(JSON.parse(readFileSync(path, "utf8")).pending).toEqual({});
  });
});

describe("the ledger file and path", () => {
  it("treats a folder named like '..x' inside the repository as inside", () => {
    expect(isLedgerPathAllowed(join(dir, "..x", "ledger.json"), dir)).toBe(false);
    expect(isLedgerPathAllowed(join(dir, "..", "ledger.json"), join(dir, "repo"))).toBe(true);
  });

  it("follows a link into the repository", () => {
    const repo = join(dir, "repo");
    mkdirSync(repo);
    symlinkSync(repo, join(dir, "link"));
    expect(isLedgerPathAllowed(join(dir, "link", "ledger.json"), repo)).toBe(false);
    expect(isLedgerPathAllowed(path, repo)).toBe(true);
  });

  it.each([["a pending entry with a made-up key", { version: 1, settledMicro: 0, pending: { x: 5 } }]])("calls %s damaged", (_name, body) => {
    writeFileSync(path, JSON.stringify(body));
    expect(openDemoLedger(path)!.remainingCents()).toBeNull();
  });
});
