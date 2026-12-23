import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import { EXPLAIN_VARIANCE_TOOL, type ExplainVarianceOutput } from "@/domains/agents/tools";
import { handleVarianceStep } from "./index";
import { namedWine } from "./named-wine";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Available = Extract<ExplainVarianceOutput["packages"][number], { status: "available" }>;
const pours = (...amounts: number[]) => amounts.map((attributedMl, n) => ({ kind: "unmatched_pour", label: "Unlinked pour", attributedMl, evidenceIds: [id(300 + n)] }));

function wine(n: number, name: string, varianceMl: number, more: Partial<Available> = {}): Available {
  const candidates = more.candidates ?? [];
  const attributedMl = candidates.reduce((sum, item) => sum + item.attributedMl, 0) + (more.otherCandidates?.attributedMl ?? 0);
  return { status: "available", packageId: id(200 + n), wineId: id(100 + n), label: `Alpha · ${name} · 2021 · 750 ml`, vintageYear: 2021, packageVolumeMl: 750, openingMl: 750,
    expectedMl: 750, countedMl: 750 + varianceMl, varianceMl, attributedMl, unexplainedMl: varianceMl - attributedMl, linkedCount: 0, candidates, citations: [], ...more };
}

function input(text: string, screen: ModelInput["context"]["screen"], messages: ModelInput["messages"], timezone: string): ModelInput {
  return {
    context: { version: 1, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog", "can_reconcile_pos"], grantRevision: "g" },
      place: { businessId: id(1), venueId: id(2), timezone }, screen, conversation: { id: id(12), turn: 1 },
      limits: { maxToolCalls: 6, maxRows: 50, canSeeCost: false }, policyRevision: "p" },
    tools: [{ name: EXPLAIN_VARIANCE_TOOL, description: "variance", inputJsonSchema: {} }], messages: [{ role: "user", text }, ...messages],
  };
}

function answer(text: string, packages: ExplainVarianceOutput["packages"], { truncated = false, timezone = "UTC" } = {}): string {
  const data = { status: "available", posIncluded: true, openingAt: "2026-12-22T01:00:00.000Z", cutoff: "2026-12-22T02:00:00.000Z", unmappedCount: 0, packages, topCitations: [] };
  const step = handleVarianceStep(input(text, { route: "/pilot/count" }, [
    { role: "assistant", callId: "v", text: JSON.stringify({ tool: EXPLAIN_VARIANCE_TOOL, input: {} }) },
    { role: "tool", callId: "v", text: JSON.stringify({ data, truncated }) }], timezone));
  return step.kind === "say" ? step.text : "";
}

const calls = (text: string, screen: ModelInput["context"]["screen"]) => {
  const step = handleVarianceStep(input(text, screen, [], "UTC"));
  return step.kind === "tool" ? step.input : null;
};

describe("the wine a question about differences names", () => {
  it.each([
    ["Why is the Chablis short?", "chablis"], ["Why are we 3 bottles of Chablis short?", "chablis"], ["Explain the variance for Chablis 2021", "chablis 2021"],
    ["Why are we short tonight?", ""], ["Why are we short 3 bottles tonight?", ""], ["Reconcile the closing shift", ""], ["Any unexplained differences since yesterday?", ""],
  ])("reads %j as “%s”", (text, words) => {
    expect(namedWine([{ role: "user", text }]).words).toBe(words);
  });

  const packages = [wine(1, "Chablis", 0), wine(2, "Merlot", -300)];
  it("answers for that wine and leaves the others out", () => {
    const text = answer("Why is Chablis short?", packages);
    expect(text).toMatch(/^No difference for “chablis”: 1 wine compared, from Dec 22, 1:00 AM UTC to /);
    expect(text).not.toContain("Merlot");
    expect(answer("Why is the Merlot short?", packages)).toMatch(/^1 wine of 1 matching “merlot” differs between the counts/);
  });

  it("says so when it isn't there, or wasn't read", () => {
    expect(answer("Why is the Rioja short?", packages)).toMatch(/^No wine in this comparison matches “rioja”\. Here is everything that was compared\.\n\n1 wine of 2 differs/);
    expect(answer("Why is the Rioja short?", packages, { truncated: true })).toMatch(/^Nothing this could read matches “rioja”\./);
  });

  it("does not answer for the wine on the page when another is named", () => {
    const screen = { route: "/pilot/stock", entity: { kind: "package" as const, id: id(202) } };
    expect(calls("Why is the Chablis short?", screen)).toEqual({});
    expect(calls("Why is this short?", screen)).toEqual({ packageId: id(202) });
    expect(calls("Why is this Merlot short?", screen)).toEqual({ packageId: id(202) });
  });
});

describe("what may explain a difference", () => {
  it("lists every record that accounts for part of it, and counts those left out", () => {
    const six = answer("Why are we short?", [wine(1, "Chablis", -600, { candidates: pours(-100, -100, -100, -100, -100, -100) })]);
    expect(six.match(/May be .*: 100 ml\./g)).toHaveLength(6);
    const more = answer("Why are we short?", [wine(1, "Chablis", -600, { candidates: pours(-100), otherCandidates: { count: 2, attributedMl: -300 } })]);
    expect(more).toContain("2 more records may explain another 300 ml.");
    expect(more).toContain("Not explained yet: 200 ml.");
  });

  it("never offers a record that accounts for none of it", () => {
    const none = answer("Why are we over?  variance", [wine(1, "Chablis", 100, { candidates: pours(0) })]);
    expect(none).not.toContain("May be");
    expect(none).toContain("Nothing on record explains it.");
  });
});

describe("when the counts were", () => {
  it("names UTC only when that is the zone in use", () => {
    expect(answer("Why are we short?", [wine(1, "Chablis", -300)])).toMatch(/between the counts on Dec 22, 1:00 AM UTC and Dec 22, 2:00 AM UTC\./);
    expect(answer("Why are we short?", [wine(1, "Chablis", -300)], { timezone: "America/Los_Angeles" })).toMatch(/between the counts on Dec 21, 5:00 PM and Dec 21, 6:00 PM\./);
  });

  it("speaks of the report's time span when the wines were counted at different times", () => {
    const own = wine(2, "Merlot", -300, { label: "Alpha · Merlot · 2021 · 750 ml (counted 2026-12-22 01:30 UTC to 2026-12-22 02:00 UTC)" });
    const text = answer("Why are we short?", [wine(1, "Chablis", -300), own]);
    expect(text.split("\n")[0]).toBe("2 wines of 2 differ in the report from Dec 22, 1:00 AM UTC to Dec 22, 2:00 AM UTC. A wine counted at other times says so beside its name.");
    expect(text).not.toContain("between the counts");
  });
});
