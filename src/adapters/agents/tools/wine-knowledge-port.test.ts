import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createReadToolRegistry, FIND_WINES_TOOL } from "@/domains/agents/tools";
import { context, fakePorts } from "@/domains/agents/tools/fixtures.test-helper";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { createWineKnowledgePort, rankWines } from "./wine-knowledge-port";

const NOW = new Date("2026-12-01T10:00:00.000Z");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Returns every row whatever scope was asked for, like a broken policy would. */
function client(lots: unknown[], grants: unknown[] = [{ id: uuid(80) }]) {
  let reads = 0;
  const db = { from: (table: string) => {
    let keyset = false;
    if (table === "stock_cellar") reads += 1;
    const next = () => { keyset = true; return q; };
    const q = { select: () => q, eq: () => q, in: () => q, is: () => q, order: () => q, range: () => q, gt: (column: string) => (column === "remaining_ml" ? q : next()), or: next,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === "scope_grants" ? grants : table === "stock_cellar" && !keyset ? lots : [], error: null }).then(resolve) };
    return q;
  } } as unknown as ReceivingDb;
  return { db, reads: () => reads };
}
const { businessId, venueId } = context().place;
const lot = (more: object = {}) => ({ lot_id: uuid(20), custody_location_id: uuid(30), owner_tenant_id: businessId, venue_id: venueId, package_count: 2, posting_version: 1,
  identity_snapshot: { package_id: uuid(40), producer_name: "Maker", wine_name: "Hill", vintage_kind: "year", vintage_year: 2020, volume_ml: 750 }, ...more });
const registry = (db: ReceivingDb) => createReadToolRegistry({ ...fakePorts({}).ports, wineKnowledge: createWineKnowledgePort(db, () => NOW) });

describe("the wine knowledge port", () => {
  it("reads the caller's stock once a turn, however many questions it answers", async () => {
    const { db, reads } = client([lot()]);
    const tools = registry(db);
    expect(await tools.run(context(), FIND_WINES_TOOL, { query: "wine for lamb" })).toMatchObject({ data: { asOf: NOW.toISOString(), winesInStock: 1, winesWithFacts: 0, wines: [], leftOut: [{ reason: "facts_not_recorded", count: 1 }] } });
    const once = reads();
    expect(await tools.run(context(), FIND_WINES_TOOL, { query: "Hill" })).toMatchObject({ data: { matched: 1 } });
    expect(reads()).toBe(once);
  });

  it("refuses another business's row instead of leaving it out", async () => {
    await expect(registry(client([lot(), lot({ lot_id: uuid(21), owner_tenant_id: uuid(99) })]).db).run(context(), FIND_WINES_TOOL, { query: "Hill" })).rejects.toMatchObject({ code: "scope_mismatch" });
  });

  it("refuses when access to the venue has ended, instead of finding no wines", async () => {
    await expect(registry(client([lot()], []).db).run(context(), FIND_WINES_TOOL, { query: "Hill" })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("hands over the facts behind each wine left out, and none where nothing is recorded", () => {
    const stock = [wine(1, { wineName: "Split" }, { style: "red" }, { style: "white", grapes: ["Syrah"] }), wine(2, {}), wine(3, { wineName: "Bubbly" }, { style: "white", body: "light" })];
    const { leftOut } = rankWines(stock, "lamb", { businessId, venueId }, NOW.toISOString());
    const sourcesFor = (n: number) => leftOut.find((left) => left.packageId === stock[n].packageId);
    expect(sourcesFor(0)).toMatchObject({ reason: "sources_disagree", sources: [{ assertionId: stock[0].evidence[0].assertionId }, { assertionId: stock[0].evidence[1].assertionId }] });
    expect(sourcesFor(1)).toMatchObject({ reason: "facts_not_recorded", sources: [] });
    expect(sourcesFor(2)).toMatchObject({ reason: "does_not_suit", sources: [{ assertionId: stock[2].evidence[0].assertionId }] });
  });

  it("drops each source's free-text reference and quotes only label words", () => {
    const found = rankWines([wine(1, { wineName: "Syrah Reserve" }, { style: "red", grapes: ["Syrah"] })], "do we have any Syrah?", { businessId, venueId }, NOW.toISOString());
    expect(found.wines[0]).toMatchObject({ foundBy: "recorded_facts", matchedOnLabel: ["Syrah"] });
    expect(JSON.stringify(found)).not.toContain("Menu page");
  });
});
