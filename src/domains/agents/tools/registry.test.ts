import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createReadTools, createReadToolRegistry, createToolRegistry, runSafely, TOOL_EVIDENCE_CEILING, ToolRefusal, type AgentTool, type AnyAgentTool,
  type ToolContext,
} from "./index";
import { BUSINESS, context, fakePorts, id, identity, lot, OBSERVED, OTHER_BUSINESS, OTHER_VENUE, VENUE } from "./fixtures.test-helper";

async function refusal(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { if (error instanceof ToolRefusal) return error.code; throw error; }
  throw new Error("expected a refusal");
}

function fakeTool(overrides: Partial<AgentTool<{ n?: number }, unknown>> = {}): AnyAgentTool {
  return {
    name: "fake_tool", description: "test", requires: ["can_view_catalog"], effect: "read",
    inputSchema: z.strictObject({ n: z.number().optional() }),
    outputSchema: z.strictObject({ count: z.number() }),
    run: async () => ({ data: { count: 1 }, evidence: [{ kind: "stock_lot", id: "x", label: "x", asOf: OBSERVED }], truncated: false }),
    ...overrides,
  } as AnyAgentTool;
}

describe("tool registry", () => {
  const stock = { lots: [lot(1, 1, 3)] };

  it("lists only the tools the actor may use, each with a JSON schema", () => {
    const registry = createReadToolRegistry(fakePorts().ports);
    const listed = registry.list(context());
    expect(listed.map((tool) => tool.name)).toEqual(["stock_on_hand", "bottle_history", "receiving_recent", "screen_describe_entity", "catalog_search"]);
    for (const tool of listed) expect(tool.inputJsonSchema).toMatchObject({ type: "object" });
    expect(registry.list(context({ capabilities: [] }))).toEqual([]);
    expect(registry.list({ ...context(), version: 2 } as never)).toEqual([]);
  });

  it("tells the model in each description what truncated and partial mean, from fixed text only", () => {
    const listed = createReadToolRegistry(fakePorts().ports).list(context());
    const description = (name: string) => listed.find((tool) => tool.name === name)?.description ?? "";
    for (const tool of listed) {
      expect(tool.description).toMatch(/truncated/);
      expect(tool.description).toMatch(/never .*(complete|whole|all)/i);
      expect(tool.description).toMatch(/partial/);
      expect(tool.description).toMatch(/never .*amount on hand/i);
    }
    expect(description("stock_on_hand")).toMatch(/coverage partial/);
    // Stock observations are advisory: no confirmation rechecks a balance, so no stock figure is a precondition.
    for (const name of ["stock_on_hand", "bottle_history", "screen_describe_entity"]) {
      expect(description(name)).toMatch(/advisory/);
      expect(description(name)).toMatch(/never .*precondition/i);
    }
    for (const name of ["stock_on_hand", "screen_describe_entity"]) {
      expect(description(name)).toMatch(/active places only/);
      expect(description(name)).toMatch(/switched off is not counted.*bottle_history/);
    }
    expect(description("receiving_recent")).toMatch(/costs/);
    // A description is fixed text: the same with no records as with records full of names.
    const full = createReadToolRegistry(fakePorts({ stock }).ports).list(context());
    expect(full.map((tool) => tool.description)).toEqual(listed.map((tool) => tool.description));
  });

  it("refuses an unknown tool", async () => {
    const registry = createReadToolRegistry(fakePorts().ports);
    expect(await refusal(registry.run(context(), "stock_delete", {}))).toBe("unknown_tool");
  });

  it("refuses every tool when the actor lacks the capability, without reading", async () => {
    const { ports, calls } = fakePorts({ stock });
    const registry = createReadToolRegistry(ports);
    for (const name of ["stock_on_hand", "bottle_history", "receiving_recent", "screen_describe_entity", "catalog_search"]) {
      expect(await refusal(registry.run(context({ capabilities: ["can_receive", "view_cost"] }), name, { bottleId: id(501) }))).toBe("forbidden");
    }
    expect(calls).toEqual([]);
  });

  it("rejects any input that names a business or venue", async () => {
    const { ports, calls } = fakePorts({ stock });
    const registry = createReadToolRegistry(ports);
    expect(await refusal(registry.run(context(), "stock_on_hand", { venueId: OTHER_VENUE }))).toBe("invalid_input");
    expect(await refusal(registry.run(context(), "stock_on_hand", { businessId: OTHER_BUSINESS }))).toBe("invalid_input");
    expect(await refusal(registry.run(context(), "receiving_recent", { days: 7, venueId: OTHER_VENUE }))).toBe("invalid_input");
    expect(await refusal(registry.run(context(), "bottle_history", { bottleId: id(501), businessId: OTHER_BUSINESS }))).toBe("invalid_input");
    expect(await refusal(registry.run(context(), "screen_describe_entity", { venueId: OTHER_VENUE }))).toBe("invalid_input");
    expect(calls).toEqual([]);
  });

  it("scopes every port call from context.place alone", async () => {
    const { ports, calls } = fakePorts({ stock });
    await createReadToolRegistry(ports).run(context(), "stock_on_hand", {});
    expect(calls[0].args[0]).toEqual({ businessId: BUSINESS, venueId: VENUE, actorId: id(11), actorUserId: id(10) });
  });

  it("refuses an invalid context", async () => {
    const registry = createReadToolRegistry(fakePorts().ports);
    const broken = { ...context(), place: { businessId: "not-an-id", venueId: VENUE, timezone: "UTC" } };
    expect(await refusal(registry.run(broken, "stock_on_hand", {}))).toBe("invalid_context");
  });

  it("enforces the output schema: an extra field fails instead of being stripped", async () => {
    const leaky = fakeTool({ run: async () => ({ data: { count: 1, note: "extra" } as never, evidence: [], truncated: false }) });
    expect(await refusal(createToolRegistry([leaky]).run(context(), "fake_tool", {}))).toBe("invalid_output");
    const badEnvelope = fakeTool({ run: async () => ({ data: { count: 1 }, evidence: [{ kind: "x" }], truncated: false }) as never });
    expect(await refusal(createToolRegistry([badEnvelope]).run(context(), "fake_tool", {}))).toBe("invalid_output");
  });

  it("refuses a number that arrives without evidence", async () => {
    const bare = fakeTool({ run: async () => ({ data: { count: 4 }, evidence: [], truncated: false }) });
    expect(await refusal(createToolRegistry([bare]).run(context(), "fake_tool", {}))).toBe("missing_evidence");
  });

  it("refuses money fields when the actor may not see cost", async () => {
    const pricey = fakeTool({
      outputSchema: z.strictObject({ count: z.number(), unitPrice: z.string().optional() }) as never,
      run: async () => ({ data: { count: 1, unitPrice: "9" } as never, evidence: [{ kind: "k", id: "i", label: "", asOf: OBSERVED }], truncated: false }),
    });
    expect(await refusal(createToolRegistry([pricey]).run(context(), "fake_tool", {}))).toBe("cost_hidden");
    await expect(createToolRegistry([pricey]).run(context({ canSeeCost: true }), "fake_tool", {})).resolves.toMatchObject({ data: { unitPrice: "9" } });
  });

  it("turns a port failure into an unavailable refusal", async () => {
    const registry = createReadToolRegistry(fakePorts({ fail: true }).ports);
    expect(await refusal(registry.run(context(), "stock_on_hand", {}))).toBe("unavailable");
  });

  it("refuses bad tool names, duplicates and write tools at construction", () => {
    expect(() => createToolRegistry([fakeTool({ name: "stock.on_hand" })])).toThrow(/tool_name_invalid/);
    expect(() => createToolRegistry([fakeTool(), fakeTool()])).toThrow(/tool_name_duplicate/);
    expect(() => createToolRegistry([fakeTool({ effect: "write" as never })])).toThrow(/tool_effect_unsupported/);
  });

  it("ships read tools only, each requiring can_view_catalog and nothing else", () => {
    for (const tool of createReadTools(fakePorts().ports)) {
      expect(tool.effect).toBe("read");
      expect(tool.requires).toEqual(["can_view_catalog"]);
    }
  });

  it("returns the evidence a tool cites", async () => {
    const result = await createReadToolRegistry(fakePorts({ stock: { lots: [lot(1, 1, 3, identity(1))] } }).ports)
      .run(context(), "stock_on_hand", {});
    expect(result.evidence).toEqual([expect.objectContaining({ kind: "stock_lot", asOf: OBSERVED })]);
  });

  describe("with a context shaped exactly like the server's context builder", () => {
    // The server lists the true scope_grants columns of the covering grant, sorted, and derives the revisions.
    const built = (capabilities: string[]): ToolContext => ({
      version: 1,
      actor: { userId: id(10), memberId: id(11), role: "staff", capabilities, grantRevision: `grants-${"a".repeat(64)}` },
      place: { businessId: BUSINESS, venueId: VENUE, timezone: "UTC" },
      screen: { route: "/pilot/stock" },
      conversation: { id: id(12), turn: 0 },
      limits: { maxToolCalls: 6, maxRows: 100, canSeeCost: false },
      policyRevision: `policy-${"b".repeat(64)}`,
    });

    it("lists every tool, and runs one, for a grant with can_view_catalog", async () => {
      const registry = createReadToolRegistry(fakePorts({ stock }).ports);
      const context = built(["can_receive", "can_view_catalog"]);
      expect(registry.list(context)).toHaveLength(5);
      await expect(registry.run(context, "stock_on_hand", {})).resolves.toMatchObject({ data: { totalsAtActivePlaces: { sealedPackages: 3 } } });
    });

    it("refuses every tool when can_view_catalog is absent, and the old word does not stand in for it", async () => {
      const { ports, calls } = fakePorts({ stock });
      const registry = createReadToolRegistry(ports);
      for (const capabilities of [["can_receive", "view_cost"], ["catalog", "can_service"]]) {
        expect(registry.list(built(capabilities))).toEqual([]);
        expect(await refusal(registry.run(built(capabilities), "stock_on_hand", {}))).toBe("forbidden");
      }
      expect(calls).toEqual([]);
    });
  });

  it("refuses a result with more evidence refs than the ceiling", async () => {
    const refs = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "stock_lot", id: `r${i}`, label: "", asOf: OBSERVED }));
    const at = (n: number) => createToolRegistry([fakeTool({ run: async () => ({ data: { count: 1 }, evidence: refs(n), truncated: false }) })]);
    await expect(at(TOOL_EVIDENCE_CEILING).run(context(), "fake_tool", {})).resolves.toMatchObject({ data: { count: 1 } });
    expect(await refusal(at(TOOL_EVIDENCE_CEILING + 1).run(context(), "fake_tool", {}))).toBe("invalid_output");
  });

  it("runSafely returns a code, never a message or a cause", async () => {
    const registry = createReadToolRegistry(fakePorts({ stock }).ports);
    expect(await runSafely(registry, context(), "stock_on_hand", {})).toMatchObject({ ok: true, result: { truncated: false } });
    expect(await runSafely(registry, context(), "stock_delete", {})).toEqual({ ok: false, code: "unknown_tool" });
    expect(await runSafely(registry, context({ capabilities: [] }), "stock_on_hand", {})).toEqual({ ok: false, code: "forbidden" });
    const failing = createReadToolRegistry(fakePorts({ fail: true }).ports);
    expect(await runSafely(failing, context(), "stock_on_hand", {})).toEqual({ ok: false, code: "unavailable" });
    const throwing = { list: () => [], run: async () => { throw new Error("secret row text"); } };
    expect(await runSafely(throwing, context(), "x", {})).toEqual({ ok: false, code: "unavailable" });
  });
});
