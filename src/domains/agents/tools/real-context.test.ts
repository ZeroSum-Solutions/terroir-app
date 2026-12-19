import { describe, expect, it } from "vitest";

// Test-only import of slice 1's real builder: the tools' own boundary test scans non-test files only.
import { buildAgentContext, type VerifiedAgentFacts } from "@/domains/agents/context";
import { createReadToolRegistry, runSafely } from "./index";
import {
  BUSINESS, VENUE, bottle, bottleRecord, catalogEntry, costRow, fakePorts, id, identity, isPlainJson, lot, receiptLine,
} from "./fixtures.test-helper";

function facts(overrides: Partial<VerifiedAgentFacts> = {}): VerifiedAgentFacts {
  return {
    actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog", "can_receive"], grantRevision: "grants-1" },
    place: { businessId: BUSINESS, venueId: VENUE, timezone: "UTC" },
    canSeeCost: false,
    policyRevision: "policy-1",
    conversation: { id: id(1300), turn: 1 },
    ...overrides,
  };
}

const ports = () => fakePorts({
  bottles: [bottleRecord()],
  catalog: [catalogEntry(1)],
  stock: { lots: [lot(1, 1, 4, identity(1))], bottles: [bottle(1, 1, 1, "open", 300, identity(1))] },
  receipts: [receiptLine(1, 1, 6, "2026-06-10T10:00:00.000Z")],
  costs: [costRow(1, 1)],
}).ports;

describe("the read tools over slice 1's real buildAgentContext", () => {
  it("runs every tool on the built context unchanged, and the entity tool on a visible screen entity", async () => {
    const context = buildAgentContext({
      facts: facts(),
      hint: { route: "/pilot/stock", entity: { kind: "wine", id: identity(1).wineId.toUpperCase() } },
      isEntityVisible: () => true,
    });
    const registry = createReadToolRegistry(ports());
    expect(registry.list(context).map((tool) => tool.name).sort())
      .toEqual(["bottle_history", "catalog_search", "receiving_recent", "screen_describe_entity", "stock_on_hand"]);
    const results = [
      await registry.run(context, "stock_on_hand", {}),
      await registry.run(context, "bottle_history", { bottleId: id(501) }),
      await registry.run(context, "receiving_recent", {}),
      await registry.run(context, "screen_describe_entity", {}),
      await registry.run(context, "catalog_search", { query: "cuvee" }),
    ];
    for (const result of results) {
      expect(result.evidence.length).toBeGreaterThan(0);
      expect(isPlainJson(result)).toBe(true);
    }
    expect(results[0].data).toMatchObject({ coverageScope: "active_places", totalsAtActivePlaces: { sealedPackages: 4, openBottles: 1 } });
    expect(results[3].data).toMatchObject({ described: true, kind: "wine", id: identity(1).wineId });
    // The built context never grants cost here, so no receipt carries a typed reference or costs.
    expect(JSON.stringify(results[2].data)).not.toMatch(/sourceRef|costs/);
  });

  it("shows costs only when the server decided so and the grant lists view_cost", async () => {
    const context = buildAgentContext({
      facts: facts({ canSeeCost: true, actor: { ...facts().actor, capabilities: ["can_view_catalog", "view_cost"] } }),
      hint: { route: "/pilot/receiving" },
      isEntityVisible: () => false,
    });
    const result = await createReadToolRegistry(ports()).run(context, "receiving_recent", {});
    expect(result.data).toMatchObject({ receipts: [{ sourceRef: "INV-1", costs: [{ costId: id(701) }] }] });
  });

  it("refuses with a code when the built context lacks can_view_catalog", async () => {
    const context = buildAgentContext({
      facts: facts({ actor: { ...facts().actor, capabilities: ["can_receive"] } }),
      hint: { route: "/pilot/stock" },
      isEntityVisible: () => false,
    });
    expect(await runSafely(createReadToolRegistry(ports()), context, "stock_on_hand", {})).toEqual({ ok: false, code: "forbidden" });
  });
});
