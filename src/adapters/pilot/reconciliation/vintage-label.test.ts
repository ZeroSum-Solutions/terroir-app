// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readLiveReconciliationWindow } from "./index";
import { NOW, SCOPE, stubDb, threeBottleShortageTables } from "./live-window.fixtures.test-helper";

type Snapshot = { vintage_kind?: string; vintage_year: number | null };

async function labelFor(vintage: Snapshot) {
  const tables = threeBottleShortageTables();
  for (const lot of tables.stock_lots.data as { disposition: { line: { identity_snapshot: Snapshot } } }[]) {
    Object.assign(lot.disposition.line.identity_snapshot, vintage);
  }
  return (await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW)).packages[0].label;
}

describe("the vintage in a reconciliation label", () => {
  it.each<[string, Snapshot]>([
    ["2021", { vintage_kind: "year", vintage_year: 2021 }],
    ["NV", { vintage_kind: "non_vintage", vintage_year: null }],
    ["vintage unknown", { vintage_kind: "unknown", vintage_year: null }],
    ["vintage unknown", { vintage_year: null }],
  ])("reads %s", async (text, vintage) => {
    expect(await labelFor(vintage)).toBe(`Domaine Test · Reserve Pinot · ${text} · 750 ml`);
  });
});
