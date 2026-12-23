import { describe, expect, it } from "vitest";
import { CONTENTS_NOTICE, createReadToolRegistry, FIND_WINES_TOOL, type FindWinesOutput, findWinesTool, type FoundWineRow, readOpenOnly, ToolRefusal, type ToolPorts, type WineFindings, type WineLeftOutRow } from "./index";
import { BUSINESS, context, fakePorts, id, isPlainJson, OBSERVED, OTHER_BUSINESS, VENUE } from "./fixtures.test-helper";

const at = { businessId: BUSINESS, venueId: VENUE };
const row = (n: number, facts = 1, more: Partial<FoundWineRow> = {}): FoundWineRow => ({
  ...at, packageId: id(1000 + n), producerName: "Maker", wineName: `Wine ${n}`, vintageKind: "year", vintageYear: 2020, volumeMl: 750, sealedPackages: 2, openBottles: 1,
  foundBy: "recorded_facts", matchedOnLabel: [], cautions: [], conflicts: [], unknown: ["body"], grapesUnclear: false,
  reasons: [{ basis: "recorded", text: "Recorded as red.", sources: Array.from({ length: facts }, (_, i) => ({ assertionId: id(n * 1000 + 5000 + i), sourceKind: "owner_tasting" as const, observedAt: OBSERVED })) }],
  ...more,
});
const findings = (wines: FoundWineRow[], more: Partial<WineFindings> = {}): WineFindings => ({
  ...at, observedAt: OBSERVED, winesInStock: wines.length, winesWithFacts: wines.length, understood: ["red"], notUsed: [], unclear: [], didYouMean: [], unchecked: [], guide: null, missing: [], wines, leftOut: [], ...more,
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
  it("says it can't tell what a wine contains, whatever it found", async () => {
    for (const [found, query] of [[findings([row(1)]), "red"], [findings([]), "red"], [findings([row(1)], { unchecked: ["cheap"] }), "cheap red"], [findings([row(1)]), "red with shellfish in it"]] as const) {
      expect(await run(found, { query }), query).toMatchObject({ ok: true, data: { mustSay: CONTENTS_NOTICE } });
    }
  });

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
    expect(await run(findings([row(1)], { leftOut: [{ packageId, producerName, wineName, vintageKind, vintageYear, volumeMl, businessId, venueId, reason: "facts_not_recorded", sources: [] }] }))).toMatchObject({ ok: false, code: "scope_mismatch" });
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

  const left = (n: number, reason: WineLeftOutRow["reason"], facts = 1): WineLeftOutRow => ({
    ...at, packageId: id(2000 + n), producerName: "Maker", wineName: `Left ${n}`, vintageKind: "year", vintageYear: 2020, volumeMl: 750, reason,
    sources: Array.from({ length: facts }, (_, i) => ({ assertionId: id(n * 1000 + 700000 + i), sourceKind: "owner_label" as const, observedAt: OBSERVED })),
  });

  it("cites the facts behind every wine it names as left out", async () => {
    const result = await run(findings([row(1)], { leftOut: [left(1, "facts_not_recorded", 0), left(2, "sources_disagree", 2), left(3, "does_not_suit")] }));
    if (!result.ok) throw new Error(result.code);
    expect(result.evidence.map((ref) => ref.id)).toEqual([VENUE, id(6000), id(702000), id(702001), id(703000)]);
    expect(result.truncated).toBe(false);
  });

  it("counts names of left-out wines toward the row cap and the evidence ceiling, and says when some are cut", async () => {
    const leftOut = [left(1, "sources_disagree"), left(2, "sources_disagree"), left(3, "sources_disagree"), left(4, "does_not_suit")];
    const capped = await run(findings([row(1)], { leftOut }), { query: "red" }, 3);
    expect(capped).toMatchObject({ truncated: true, data: { leftOut: [{ count: 3, examples: ["Maker · Left 1 · 2020 · 750 ml", "Maker · Left 2 · 2020 · 750 ml"] }, { count: 1, examples: [] }] } });
    const heavy = await run(findings([row(1, 150)], { leftOut: [left(1, "sources_disagree", 60)] }));
    expect(heavy).toMatchObject({ truncated: true, data: { leftOut: [{ count: 1, examples: [] }] } });
  });

  it("counts what is not confirmed over every match, listed or not", async () => {
    const disputed = row(2, 1, { conflicts: [{ field: "style", text: "Sources disagree about style: red or white.", sources: [] }] });
    const wines = [...Array.from({ length: 20 }, (_, i) => row(i + 10)), disputed, row(1, 0, { foundBy: "label_only", reasons: [] })];
    const result = await run(findings(wines), { query: "red", limit: 20 });
    expect(result).toMatchObject({ data: { matched: 22, labelOnly: 1, notConfirmed: 2 } });
  });

  it("lists only open bottles when asked, and says how many more match", async () => {
    expect(await run(findings([row(1), row(2, 1, { openBottles: 0 })]), { query: "red", openOnly: true })).toMatchObject({ truncated: false, data: { matched: 1, matchedNotOpen: 1, wines: [{ openBottles: 1 }] } });
    expect(await run(findings([row(1)]))).toMatchObject({ data: { matchedNotOpen: null } });
  });

  it.each(["red safe for a shellfish allergy", "vegan white", "gluten free red", "white for a pregnant guest", "red without sulphites", "wines that contain shellfish", "wines made with fish", "whites that have oysters in them"])("lists no wine for %s, whoever asks", async (query) => {
    const result = await run(findings([row(1)], { leftOut: [left(1, "sources_disagree")] }), { query });
    expect(result).toMatchObject({ ok: true, data: { notAnswered: "health_or_diet", matched: 0, wines: [], leftOut: [], understood: [] } });
    expect(JSON.stringify(result)).not.toContain("Maker");
  });

  it.each([
    ["red for a guest on zorbamine", ["zorbamine"]], ["dry white without oak", ["not oak"]], ["cheap red", ["cheap"]], ["red under $30", ["under $30"]],
  ])("names no wine when a word can't be checked: %s", async (query, unchecked) => {
    const result = await run(findings([row(1)], { unchecked, leftOut: [left(1, "sources_disagree")] }), { query });
    expect(result).toMatchObject({ ok: true, truncated: false, data: { notAnswered: "not_understood", understood: ["red"], notUsed: unchecked, wines: [], leftOut: [], matched: 0, fullyFits: 0 } });
    expect(JSON.stringify(result)).not.toContain("Maker");
  });

  it("still answers when only how the food is cooked went unused", async () => {
    expect(await run(findings([row(1)], { notUsed: ["medium rare"] }), { query: "red for steak medium rare" })).toMatchObject({ ok: true, data: { notAnswered: null, matched: 1 } });
  });

  it("reads “open” in the question itself, whatever the caller says", async () => {
    const two = findings([row(1), row(2, 1, { openBottles: 0 })]);
    for (const input of [{ query: "Which open wines go with lamb?" }, { query: "Which open wines go with lamb?", openOnly: false }]) expect(await run(two, input)).toMatchObject({ data: { matched: 1, matchedNotOpen: 1 } });
    for (const query of ["What red should I open for lamb?", "Which unopened reds go with lamb?", "Do we have Open Road Syrah?"]) expect(await run(two, { query })).toMatchObject({ data: { matched: 2, matchedNotOpen: null } });
  });

  it("looks for the words as said, without the “open” that is about the bottle", () => {
    expect(readOpenOnly("Do we have Open Road Syrah?")).toEqual({ openOnly: false, text: "Do we have Open Road Syrah?" });
    for (let again = 0; again < 2; again += 1) expect(readOpenOnly("Which open wines go with lamb?")).toMatchObject({ openOnly: true, text: expect.not.stringContaining("open") });
  });

  it("counts a full fit only with a recorded fact, nothing against it and, for a dish, the guide for it", async () => {
    const guide = (text: string) => ({ basis: "pairing_guide" as const, text, sources: [] });
    const wines = [row(1), row(2, 1, { reasons: [guide("Red suits lamb.")] }), row(3, 1, { reasons: [guide("Red suits lamb.")], cautions: [guide("The guide prefers full.")] }), row(4, 0, { foundBy: "label_only", reasons: [] })];
    expect(await run(findings(wines))).toMatchObject({ data: { matched: 4, fullyFits: 2 } });
    expect(await run(findings(wines, { guide: { label: "Guide", version: 1 } }))).toMatchObject({ data: { matched: 4, fullyFits: 1 } });
    expect(await run(findings(wines, { missing: ["2018"] }))).toMatchObject({ data: { fullyFits: 0 } });
  });

  it("counts the wines the guide argues against and never for", async () => {
    const said = (text: string) => ({ basis: "pairing_guide" as const, text, sources: [] });
    const wines = [row(1), row(2, 1, { cautions: [said("The guide prefers white.")] }), row(3, 1, { reasons: [said("Red suits lamb.")], cautions: [said("The guide prefers full.")] })];
    expect(await run(findings(wines))).toMatchObject({ data: { matched: 3, againstGuide: 1 } });
  });

  it("says its rules in the 400 characters a live provider is sent", () => {
    const { description } = findWinesTool(fakePorts({}).ports);
    expect(description.length).toBeLessThan(400);
    for (const rule of ["not recorded", "label_only", "suggest no wine", "truncated"]) expect(description).toContain(rule);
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
