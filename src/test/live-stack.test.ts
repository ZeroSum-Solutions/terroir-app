// The runner-side target check, with no database: the database URL must reach
// the project's own container before any repair runs or a marker is issued.
// The readers are injected; scripts/local/live-stack.mjs wires the real ones.
import { describe, expect, it, vi } from "vitest";

import { verifyLiveTarget } from "../../scripts/local/live-stack.mjs";
import { FIXTURE_ID_BLOCK, liveRepairSql } from "../../scripts/local/live-verification.mjs";

const STATUS = { API_URL: "http://127.0.0.1:58321", DB_URL: "postgresql://postgres:synthetic@127.0.0.1:58322/postgres" };

function harness(read: { container?: string; url?: string; repair?: string } = {}) {
  const calls = { repair: [] as string[], issued: [] as unknown[], log: [] as string[] };
  const options = {
    home: "/synthetic-home",
    log: (line: string) => calls.log.push(line),
    read: {
      container: vi.fn(() => read.container ?? "7000000000000000001"),
      url: vi.fn(() => read.url ?? "7000000000000000001"),
      repair: vi.fn((sql: string) => { calls.repair.push(sql); return read.repair ?? "0|0"; }),
    },
    issue: vi.fn((record: unknown) => { calls.issued.push(record); return "a".repeat(64); }),
  };
  return { calls, options };
}

describe("verifyLiveTarget", () => {
  it("refuses a database URL that reaches another cluster, before any repair or marker", () => {
    const { calls, options } = harness({ url: "7000000000000000002" });
    expect(() => verifyLiveTarget(STATUS, options)).toThrow(/^REFUSING: the database URL reaches another cluster/);
    expect(options.read.url).toHaveBeenCalledWith(STATUS.DB_URL);
    expect(calls.repair).toEqual([]);
    expect(calls.issued).toEqual([]);
  });

  it("refuses when the container's cluster id is not a number, even if both reads agree", () => {
    const { calls, options } = harness({ container: "", url: "" });
    expect(() => verifyLiveTarget(STATUS, options)).toThrow(/^REFUSING: the database URL reaches another cluster/);
    expect(calls.repair).toEqual([]);
    expect(calls.issued).toEqual([]);
  });

  it("refuses an unreadable repair result and issues no marker", () => {
    const { calls, options } = harness({ repair: "UPDATE 3" });
    expect(() => verifyLiveTarget(STATUS, options)).toThrow(/unexpected result/);
    expect(calls.issued).toEqual([]);
  });

  it("repairs only the fixture block, then issues a marker bound to the verified URLs and cluster", () => {
    const { calls, options } = harness({ repair: "1|2" });
    expect(verifyLiveTarget(STATUS, options)).toBe("a".repeat(64));
    expect(calls.repair).toEqual([liveRepairSql(FIXTURE_ID_BLOCK)]);
    expect(calls.issued).toEqual([{
      home: "/synthetic-home", apiUrl: STATUS.API_URL, dbUrl: STATUS.DB_URL, systemIdentifier: "7000000000000000001",
    }]);
    expect(calls.log[0]).toBe("verify:phase live: cluster 7000000000000000001 behind the database URL is the project's database container");
    expect(calls.log[1]).toBe(`verify:phase live: recovery reactivated 1 place(s) and reset 2 venue grant(s) in the ${FIXTURE_ID_BLOCK} fixture block`);
  });
});
