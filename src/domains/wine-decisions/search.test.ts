import { describe, expect, it, vi } from "vitest";
import type { TypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
import { evaluateWineSearch, evaluateWineEvidence, type WineSearchInput } from "./search";

const input: WineSearchInput = {
  disclosure: "public", query: "Find Burgundy Pinot Noir",
  evidence: [{ key: "region", value: "Burgundy", sourceId: "synthetic_query_v1" }],
  filters: { grape: "Pinot Noir", region: "Burgundy", vintageFrom: 2020, vintageTo: 2024 },
};
const client = (): TypeSafeJevClient => ({ choose: vi.fn().mockResolvedValue({ status: "unavailable", reason: "missing_token", elapsedMs: 0 }) });

describe("controlled search and binary evidence helpers", () => {
  it("keeps explicit filters out of model control and returns them unchanged", async () => {
    const provider = client();
    const result = await evaluateWineSearch(provider, input);
    expect(result.filters).toEqual(input.filters);
    const [request] = vi.mocked(provider.choose).mock.calls[0];
    expect(request.question.choices.map(({ id }) => id)).toEqual(["wine_name", "producer", "region", "grape", "style", "uncertain"]);
    expect(request.state).not.toHaveProperty("filters");
  });
  it("rejects SQL, scope injection and invalid vintage ranges before any provider call", async () => {
    const provider = client();
    for (const filters of [{ sql: "SELECT *" }, { tenant: "other" }, { vintageFrom: 2024, vintageTo: 2020 }]) {
      expect(await evaluateWineSearch(provider, { ...input, filters } as WineSearchInput)).toMatchObject({ decision: { reason: "invalid_filters" } });
    }
    expect(provider.choose).not.toHaveBeenCalled();
  });
  it("supports binary evidence classification with explicit abstention and disclosure", async () => {
    const provider = client();
    const { filters: _filters, ...context } = input;
    await evaluateWineEvidence(provider, context);
    const [request] = vi.mocked(provider.choose).mock.calls[0];
    expect(request.question.choices.map(({ id }) => id)).toEqual(["supported", "contradicted", "uncertain"]);
    expect(request.disclosure).toBe("public");
  });
});
