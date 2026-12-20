import { describe, expect, it } from "vitest";

import type { ToolScope } from "@/domains/agents/tools";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { CatalogReadUnavailable, createAgentToolPorts } from "./index";

/** `searchCandidates` over a stand-in client: one RPC, its payload checked before any row reaches the tool. */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope: ToolScope = { businessId: id(1), venueId: id(2), actorId: id(11), actorUserId: id(10) };
const row = (n: number, over: Record<string, unknown> = {}) => ({
  approval_id: id(800 + n), business_id: id(1), venue_id: id(2), package_id: id(200 + n), package_kind: "bottle",
  volume_ml: 750, vintage_kind: "year", vintage_year: 2019, wine_id: id(100 + n), wine_name: `Cuvee ${n}`,
  producer_name: "Synthetic Estate", country_code: null, ...over,
});

function portWith(answer: { data: unknown; error: unknown }) {
  const calls: [string, unknown][] = [];
  const client = {
    rpc(name: string, args: unknown) { calls.push([name, args]); return Promise.resolve(answer); },
    from() { throw new Error("the search reads no table"); },
  } as unknown as ReceivingDb;
  return { catalog: createAgentToolPorts(client, () => new Date(0)).catalog, calls };
}

describe("catalog read port: searchCandidates", () => {
  it("makes one call with the scope, the words and the limit, and maps the rows", async () => {
    const { catalog, calls } = portWith({ data: { approved: 7, more: false, rows: [row(1), row(2)] }, error: null });
    const found = await catalog.searchCandidates!(scope, ["cuvee", "1"], 50);
    expect(calls).toEqual([["pilot_agent_catalog_candidates", { p_business_id: id(1), p_venue_id: id(2), p_words: ["cuvee", "1"], p_limit: 50 }]]);
    expect(found).toEqual({ approvedPackages: 7, rows: [1, 2].map((n) => ({
      businessId: id(1), venueId: id(2), approvalId: id(800 + n), packageId: id(200 + n), packageKind: "bottle", countryCode: null,
      wineId: id(100 + n), producerName: "Synthetic Estate", wineName: `Cuvee ${n}`, vintageKind: "year", vintageYear: 2019, volumeMl: 750,
    })) });
  });

  it("answers null when there are more candidates than the limit", async () => {
    const { catalog } = portWith({ data: { approved: 9000, more: true, rows: [] }, error: null });
    expect(await catalog.searchCandidates!(scope, ["cuvee"], 50)).toBeNull();
  });

  it.each([
    ["an error", { data: null, error: { message: "permission denied" } }, "catalog_search_unavailable"],
    ["an unreadable payload", { data: { approved: 1, rows: [] }, error: null }, "catalog_search_unreadable"],
    ["a bad row", { data: { approved: 1, more: false, rows: [row(1, { volume_ml: 0 })] }, error: null }, "catalog_search_unreadable"],
    ["rows with more", { data: { approved: 1, more: true, rows: [row(1)] }, error: null }, "catalog_search_unreadable"],
    ["more rows than the limit", { data: { approved: 9, more: false, rows: [row(1), row(2), row(3)] }, error: null }, "catalog_search_unreadable"],
    ["more rows than approved", { data: { approved: 1, more: false, rows: [row(1), row(2)] }, error: null }, "catalog_search_unreadable"],
    ["a row from another venue", { data: { approved: 2, more: false, rows: [row(1, { venue_id: id(902) })] }, error: null }, "catalog_search_scope_mismatch"],
    ["a row from another business", { data: { approved: 2, more: false, rows: [row(1, { business_id: id(901) })] }, error: null }, "catalog_search_scope_mismatch"],
  ])("refuses %s", async (_, answer, reason) => {
    const { catalog } = portWith(answer);
    const read = catalog.searchCandidates!(scope, ["cuvee"], 2);
    await expect(read).rejects.toBeInstanceOf(CatalogReadUnavailable);
    await expect(read).rejects.toMatchObject({ message: reason });
  });
});
