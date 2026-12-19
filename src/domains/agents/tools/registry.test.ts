import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createReadTools, createReadToolRegistry, createToolRegistry, ToolRefusal, type AgentTool, type AnyAgentTool } from "./index";
import { BUSINESS, context, fakePorts, id, identity, lot, OBSERVED, OTHER_BUSINESS, OTHER_VENUE, VENUE } from "./fixtures.test-helper";

async function refusal(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { if (error instanceof ToolRefusal) return error.code; throw error; }
  throw new Error("expected a refusal");
}

function fakeTool(overrides: Partial<AgentTool<{ n?: number }, unknown>> = {}): AnyAgentTool {
  return {
    name: "fake_tool", description: "test", requires: ["catalog"], effect: "read",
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
    expect(listed.map((tool) => tool.name)).toEqual(["stock_on_hand", "bottle_history", "receiving_recent", "screen_describe_entity"]);
    for (const tool of listed) expect(tool.inputJsonSchema).toMatchObject({ type: "object" });
    expect(registry.list(context({ capabilities: [] }))).toEqual([]);
    expect(registry.list({ ...context(), version: 2 } as never)).toEqual([]);
  });

  it("refuses an unknown tool", async () => {
    const registry = createReadToolRegistry(fakePorts().ports);
    expect(await refusal(registry.run(context(), "stock_delete", {}))).toBe("unknown_tool");
  });

  it("refuses every tool when the actor lacks the capability, without reading", async () => {
    const { ports, calls } = fakePorts({ stock });
    const registry = createReadToolRegistry(ports);
    for (const name of ["stock_on_hand", "bottle_history", "receiving_recent", "screen_describe_entity"]) {
      expect(await refusal(registry.run(context({ capabilities: ["receive"] }), name, { bottleId: id(501) }))).toBe("forbidden");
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

  it("ships read tools only, each requiring catalog", () => {
    for (const tool of createReadTools(fakePorts().ports)) {
      expect(tool.effect).toBe("read");
      expect(tool.requires).toEqual(["catalog"]);
    }
  });

  it("returns the evidence a tool cites", async () => {
    const result = await createReadToolRegistry(fakePorts({ stock: { lots: [lot(1, 1, 3, identity(1))] } }).ports)
      .run(context(), "stock_on_hand", {});
    expect(result.evidence).toEqual([expect.objectContaining({ kind: "stock_lot", asOf: OBSERVED })]);
  });
});
