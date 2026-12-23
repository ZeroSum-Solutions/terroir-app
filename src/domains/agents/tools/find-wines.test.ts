import { describe, expect, it } from "vitest";
import { createReadToolRegistry, FIND_WINES_TOOL, type FindWinesOutput, type FoundWineRow, ToolRefusal, type ToolPorts, type WineFindings } from "./index";
import { BUSINESS, context, fakePorts, id, isPlainJson, OBSERVED, OTHER_BUSINESS, VENUE } from "./fixtures.test-helper";

const at = { businessId: BUSINESS, venueId: VENUE };
const row = (n: number, facts = 1, more: Partial<FoundWineRow> = {}): FoundWineRow => ({
  ...at, packageId: id(1000 + n), producerName: "Maker", wineName: `Wine ${n}`, vintageKind: "year", vintageYear: 2020, volumeMl: 750, sealedPackages: 2, openBottles: 1,
  foundBy: "recorded_facts", matchedOnLabel: [], cautions: [], conflicts: [], unknown: ["body"], grapesUnclear: false,
  reasons: [{ basis: "recorded", text: "Recorded as red.", sources: Array.from({ length: facts }, (_, i) => ({ assertionId: id(n * 1000 + 5000 + i), sourceKind: "owner_tasting" as const, observedAt: OBSERVED })) }],
  ...more,
});
const findings = (wines: FoundWineRow[], more: Partial<WineFindings> = {}): WineFindings => ({
  ...at, observedAt: OBSERVED, winesInStock: wines.length, winesWithFacts: wines.length, understood: ["red"], notUsed: [], unclear: [], didYouMean: [], guide: null, missing: [], wines, leftOut: [], ...more,
});
type Outcome = { ok: true; data: FindWinesOutput; evidence: { kind: string; id: string }[]; truncated: boolean; read?: string } | { ok: false; code: string };
async function outcome(ports: ToolPorts, input: unknown, maxRows = 50): Promise<Outcome> {
  try {
    const result = await createReadToolRegistry(ports).run(context({ maxRows }), FIND_WINES_TOOL, input);
    return { ok: true, ...result, data: result.data as FindWinesOutput };
  } catch (error) {
    if (error instanceof ToolRefusal) return { ok: false, code: error.code };
    throw error;
  }
}
const run = (found: WineFindings, input: unknown = { query: "red" }, maxRows?: number) => outcome({ ...fakePorts({}).ports, wineKnowledge: { findWines: async () => found } }, input, maxRows);

describe("find_wines", () => {
  it("cites the stock read and every fact once, and leaves out a source's free text even if a port sends it", async () => {
    const shared = row(1);
    Object.assign(shared.reasons[0].sources[0], { sourceRef: "SENTINEL paid 48 a bottle" });
    shared.cautions = [{ basis: "pairing_guide", text: "Light body is thin for lamb.", sources: shared.reasons[0].sources }];
    const result = await run(findings([shared]));
    expect(result).toMatchObject({ ok: true, truncated: false, read: "rows" });
    if (!result.ok) return;
    expect(result.evidence.map(({ kind, id: ref }) => [kind, ref])).toEqual([["stock_read", VENUE], ["wine_fact", shared.reasons[0].sources[0].assertionId]]);
    expect(result.data.wines[0]).toMatchObject({ wine: "Maker · Wine 1 · 2020 · 750 ml", sealedPackages: 2, openBottles: 1, unknown: ["body"] });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
    expect(isPlainJson(result)).toBe(true);
  });

  it("refuses a wine from another business, listed or left out", async () => {
    const foreign = { ...row(2), businessId: OTHER_BUSINESS };
    expect(await run(findings([row(1), foreign]))).toMatchObject({ ok: false, code: "scope_mismatch" });
    const { packageId, producerName, wineName, vintageKind, vintageYear, volumeMl, businessId, venueId } = foreign;
    expect(await run(findings([row(1)], { leftOut: [{ packageId, producerName, wineName, vintageKind, vintageYear, volumeMl, businessId, venueId, reason: "facts_not_recorded" }] }))).toMatchObject({ ok: false, code: "scope_mismatch" });
  });

  it("stops at the asked limit, the row cap and the evidence ceiling, never with part of a wine's facts", async () => {
    const shown = async (...args: Parameters<typeof run>) => { const result = await run(...args); return result.ok ? { n: result.data.wines.length, evidence: result.evidence.length, truncated: result.truncated } : result; };
    const many = findings(Array.from({ length: 30 }, (_, i) => row(i + 1)));
    expect(await shown(many)).toEqual({ n: 10, evidence: 11, truncated: true });
    expect(await shown(many, { query: "red", limit: 3 })).toEqual({ n: 3, evidence: 4, truncated: true });
    expect(await shown(many, { query: "red", limit: 20 }, 4)).toEqual({ n: 4, evidence: 5, truncated: true });
    const heavy = findings([row(1, 120), row(2, 120)]);
    expect(await shown(heavy)).toEqual({ n: 1, evidence: 121, truncated: true });
  });

  it("is empty only when nothing was listed or left out", async () => {
    expect(await run(findings([]))).toMatchObject({ ok: true, read: "empty" });
  });

  it("refuses an empty or over-long request, and is offered only with its port", async () => {
    expect(await run(findings([]), { query: "  " })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await run(findings([]), { query: "a".repeat(501) })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await outcome(fakePorts({}).ports, { query: "red" })).toMatchObject({ ok: false, code: "unknown_tool" });
  });
});
