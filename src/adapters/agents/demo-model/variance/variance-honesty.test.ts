import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import { EXPLAIN_VARIANCE_TOOL, type ExplainVarianceOutput } from "@/domains/agents/tools";
import { handleVarianceStep } from "./index";
import { winesNamed } from "./named-wine";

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

type Screen = ModelInput["context"]["screen"];
function answer(text: string, packages: ExplainVarianceOutput["packages"], { truncated = false, timezone = "UTC", screen = { route: "/pilot/count" } as Screen } = {}): string {
  const data = { status: "available", posIncluded: true, openingAt: "2026-12-22T01:00:00.000Z", cutoff: "2026-12-22T02:00:00.000Z", unmappedCount: 0, packages, topCitations: [] };
  const step = handleVarianceStep(input(text, screen, [
    { role: "assistant", callId: "v", text: JSON.stringify({ tool: EXPLAIN_VARIANCE_TOOL, input: {} }) },
    { role: "tool", callId: "v", text: JSON.stringify({ data, truncated }) }], timezone));
  return step.kind === "say" ? step.text : "";
}

const calls = (text: string, screen: ModelInput["context"]["screen"]) => {
  const step = handleVarianceStep(input(text, screen, [], "UTC"));
  return step.kind === "tool" ? step.input : null;
};

describe("the wine a question about differences names", () => {
  const packages = [wine(1, "Chablis", 0), wine(2, "Merlot", -300)];
  it.each([
    ["Why is the Chablis short?", "chablis"], ["Why are we 3 bottles of Chablis short?", "chablis"], ["Explain the variance for Chablis 2021", "chablis 2021"],
    ["Why are we short tonight?", ""], ["Why are we short 3 bottles tonight?", ""], ["Reconcile the closing shift", ""], ["Any unexplained differences since yesterday?", ""],
  ])("reads %j as “%s”", (text, words) => {
    expect(winesNamed(text, packages)).toMatchObject({ words, missed: "" });
  });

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

  it("knows a wine named before the word shortage", () => {
    const packages = [wine(1, "Chablis", -100), wine(2, "Merlot", -300)];
    expect(winesNamed("What happened with the Merlot shortage?", packages).found).toEqual([packages[1]]);
    expect(winesNamed("What happened with the Rioja shortage?", packages)).toMatchObject({ found: [], missed: "rioja" });
  });

  it("does not answer for the wine on the page when another is named", () => {
    const screen = { route: "/pilot/stock", entity: { kind: "package" as const, id: id(202) } };
    expect(calls("Why is the Chablis short?", screen)).toEqual({ wine: "chablis" });
    expect(calls("Why is this short?", screen)).toEqual({ packageId: id(202) });
    expect(calls("Why is this Merlot short?", screen)).toEqual({ packageId: id(202) });
  });
});

describe("sizes, amounts and more than one wine in a question", () => {
  const small = wine(1, "Chablis", -100), big = wine(2, "Chablis", -200, { label: "Alpha · Chablis · 2021 · 1500 ml", packageVolumeMl: 1500 });
  const merlot = wine(3, "Merlot", -300), margaux = wine(4, "Margaux", -400), all = [small, big, merlot, margaux];
  const found = (text: string) => { const { found: some, missed } = winesNamed(text, all); return [some.map(({ packageId }) => all.findIndex((one) => one.packageId === packageId) + 1), missed]; };

  it.each([
    ["Why is the Chablis magnum short?", [2]], ["Why is the Chablis 1.5 L short?", [2]], ["Why is the Chablis 750ml missing?", [1]], ["Why is 750 ml Chablis short?", [1]],
    ["Why are we 750 ml short on Chablis?", [1, 2]], ["We're 750ml short on Chablis, why?", [1, 2]], ["Why are we short by 750 ml on Chablis?", [1, 2]], ["Why is Chablis 300 ml short?", [1, 2]],
    ["Why are we short 300ml on Merlot?", [3]], ["Why are we short 750 ml of Merlot?", [3]], ["Why is there a 750 ml shortage of Merlot?", [3]],
    ["Why is Chablis two bottles short?", [1, 2]], ["Why is Merlot a couple of bottles short?", [3]], ["Why is Merlot half a case short?", [3]], ["Why are we a dozen bottles of Merlot short?", [3]],
    ["Why is Margaux 2021 short?", [4]], ["Why is Margaux short since Mar 2026?", [4]],
    ["Why is Chablis short and Merlot over?", [1, 2, 3]], ["Why is Merlot short and why is Margaux over?", [3, 4]], ["Why is Merlot short after service?", [3]], ["Why are we short on Merlot after the party?", [3]], ["Why is Merlot short, please, and thanks?", [3]],
  ])("finds what is asked about: %s", (text, numbers) => {
    expect(found(text)).toEqual([numbers, ""]);
  });

  it.each([
    ["Why are we short Chablis and Rioja?", [1, 2], "rioja"], ["Why is Chablis short and Rioja over?", [1, 2], "rioja"], ["Why are we short Merlot, Rioja and Margaux?", [3, 4], "rioja"],
    ["Why is Margaux 2019 short?", [], "margaux 2019"],
  ])("says which one isn't there: %s", (text, numbers, missed) => {
    expect(found(text)).toEqual([numbers, missed]);
  });

  it("doesn't answer for the page's 750 ml bottle when the magnum is asked about", () => {
    const screen = { route: "/pilot/stock", entity: { kind: "package", id: merlot.packageId } } as Screen;
    expect(calls("Why is the magnum short?", screen)).toEqual({ wine: "1500 ml" });
    expect(answer("Why is the magnum short?", [merlot], { screen })).toMatch(/^No wine in this comparison matches “1500 ml”/);
    expect(calls("Why are we 750 ml short?", screen)).toEqual({ packageId: merlot.packageId });
  });

  it("asks for the named wines first, so a long report can't cut them off", () => {
    expect(calls("Why is Chablis short and Merlot over?", { route: "/pilot/count" })).toEqual({ wine: "chablis merlot" });
    expect(calls("Why are we short tonight?", { route: "/pilot/count" })).toEqual({});
  });
});

describe("a question that names no compared wine", () => {
  const RESERVE = wine(3, "Cellar Reserve", 0), packages = [wine(1, "Chablis", -100), wine(2, "Merlot", -300), RESERVE];
  const screen: Screen = { route: "/pilot/stock", entity: { kind: "package", id: id(202) } };

  it.each(["What’s the unexplained variance?", "Explain the POS variance", "What’s the closing variance?", "Show the opening variance", "Explain our wine shortage", "What’s the count variance?", "We’re short, why?", "What's our biggest shortage?", "Why are we short after service?", "Can you explain the variance?", "Why aren’t we reconciled? Any variance?", "Why are we short in the cellar?"])("is answered for everything, with nothing said to be missing: %s", (text) => {
    const said = answer(text, packages);
    expect(said).toMatch(/^2 wines of 3 differ /);
    expect(said).not.toContain("matches “");
  });

  it("is about the wine on the page, but “this week” isn't", () => {
    expect(calls("Can you explain the variance?", screen)).toEqual({ packageId: id(202) });
    expect(calls("Why is this wine short?", screen)).toEqual({ packageId: id(202) });
    expect(calls("Why is Chablis short this week?", screen)).toEqual({ wine: "chablis" });
    expect(calls("Why is Chablis short, and is it the till?", screen)).toEqual({ wine: "chablis" });
    expect(answer("Why is there such a variance?", packages, { screen })).toMatch(/^1 wine of 1 differs /);
  });

  it("can name two wines, and says which one isn't there", () => {
    expect(answer("Why are Chablis and Merlot short?", packages)).toMatch(/^2 wines of 2 matching “chablis and merlot” differ /);
    const half = answer("Why are Chablis and Rioja short?", packages);
    expect(half).toMatch(/^1 wine of 1 matching “chablis” differs /);
    expect(half).toContain("No wine in this comparison matches “rioja”.");
  });
});

describe("the size and the vintage in a question", () => {
  const own = " (counted 2026-12-22 01:30 UTC to 2026-12-22 02:00 UTC)";
  const small = wine(1, "Chablis", -100), big = wine(2, "Chablis", -200, { label: `Alpha · Chablis · 2021 · 1500 ml${own}`, packageVolumeMl: 1500 });

  it.each([["Why is 750 ml Chablis short?", "750 ml: 100 ml"], ["Why is the 1.5L Chablis short?", "1500 ml (counted"], ["Why is the magnum of Chablis short?", "1500 ml (counted"]])("pick the wine: %s", (text, shown) => {
    const said = answer(text, [small, big]);
    expect(said).toMatch(/^1 wine of 1 matching /);
    expect(said).toContain(shown);
  });

  it("leave an amount that is short alone", () => {
    expect(answer("Why are we 750 ml short on Chablis?", [small, big])).toMatch(/^2 wines of 2 matching “chablis” differ/);
  });

  it("never take the day of a count for a vintage", () => {
    expect(answer("Why is the 2026 Chablis short?", [big])).toMatch(/^No wine in this comparison matches “chablis 2026”\./);
  });

  it("gives a wine that balances its own count times", () => {
    const even = wine(2, "Merlot", 0, { label: `Alpha · Merlot · 2021 · 750 ml${own}` });
    expect(answer("Why is the Merlot short?", [small, even])).toMatch(/^No difference for “merlot”: 1 wine compared, from Dec 22, 1:30 AM UTC to Dec 22, 2:00 AM UTC\./);
  });
});

it("keeps the whole reply within its limit when a wine wasn't found", () => {
  const many = Array.from({ length: 12 }, (_, n) => wine(n + 1, `${"Long name ".repeat(40)}${n}`, -100));
  expect(answer("Why is the Rioja short?", many).length).toBeLessThanOrEqual(6000);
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
