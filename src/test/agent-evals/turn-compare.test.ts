import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseArgs } from "./assistant-evals-args";
import type { AssistantEvalReport } from "./turn-case";
import { compareReports, parseBaseline } from "./turn-compare";
import { GUIDED_CASES } from "./turn-guided.cases";
import { applicable, GUIDED_LANE } from "./turn-lanes";
import { runAssistantEvals } from "./turn-runner";

const parser = vi.hoisted(() => ({ broken: false }));

/** The guided assistant's own parser, or one that loses the wine and the place a person named. */
vi.mock("@/adapters/agents/demo-model/parse-intent", async (original) => {
  const real = await original<typeof import("@/adapters/agents/demo-model/parse-intent")>();
  return { ...real, parseGuidedIntent: (raw: string) => {
    const intent = real.parseGuidedIntent(raw);
    return parser.broken && intent.kind !== "help" ? { ...intent, wineTokens: [], placeTokens: [] } : intent;
  } };
});

beforeEach(() => { parser.broken = false; });

const guided = () => runAssistantEvals(GUIDED_CASES, 1, GUIDED_LANE);
const saved = (report: AssistantEvalReport) => parseBaseline(JSON.stringify(report));

describe("comparing two eval reports", () => {
  it("fails when a broken intent parser breaks cases that passed before, naming them, and is clean when nothing changed", async () => {
    const before = await guided();
    expect(before.meetsBar).toBe(true);
    expect(compareReports(saved(before), await guided())).toEqual({ sameAdapter: true, regressions: [], fixed: [], added: [] });

    parser.broken = true;
    const after = await guided();
    const { regressions } = compareReports(saved(before), after);
    const ids = regressions.map((entry) => entry.id);
    expect(ids).toEqual(expect.arrayContaining(["stock.one-wine", "stock.one-place", "stock.a-wine-that-is-not-here", "count.sealed-bottles"]));
    expect(ids).not.toContain("receive.the-one-close-match");
    expect(regressions.find((entry) => entry.id === "stock.one-wine")!.reason).toContain("states.wines");

    parser.broken = false;
    expect(compareReports(saved(after), await guided())).toMatchObject({ regressions: [], fixed: expect.arrayContaining(["stock.one-wine"]) });
  });

  it("counts a case that is gone or no longer runs as a regression, and a new one as new", async () => {
    const before = await guided();
    const [first, second, ...rest] = before.cases;
    const after: AssistantEvalReport = { ...before, cases: [...rest, { ...first, id: "stock.new-case" }], notApplicable: [{ id: second.id, needs: "follow-ups" }] };
    expect(compareReports(saved(before), after)).toMatchObject({
      regressions: [{ id: first.id, reason: "did not run: the case is gone" }, { id: second.id, reason: "did not run: the adapter has no follow-ups" }],
      added: ["stock.new-case"],
    });
  });

  it("compares two versions of one adapter, never two models", async () => {
    const report = await guided();
    const other = { ...report, adapter: { ...report.adapter, source: "sha256:000000000000" } };
    expect(compareReports(saved(other), report)).toMatchObject({ sameAdapter: false, regressions: [] });
    const live = { ...report, adapter: { ...report.adapter, lane: "live" as const } };
    expect(() => compareReports(saved(live), report)).toThrow("cannot compare guided (guided-demo) with a baseline of live (guided-demo)");
  });

  it.each([["not json", "is not JSON"], ["{}", "not a version 2"], ["{\"version\":1,\"suite\":\"assistant-turns\",\"cases\":[]}", "not a version 2"]])(
    "refuses %j as a baseline", (text, message) => { expect(() => parseBaseline(text)).toThrow(message); });

  it("refuses a report that lists a case twice, on either side", async () => {
    const report = await guided();
    const [first] = report.cases;
    expect(() => compareReports(saved(report), { ...report, cases: [{ ...first, pass: false }, ...report.cases] })).toThrow("this run lists a case twice");
    expect(() => saved({ ...report, cases: [report.cases[0], report.cases[0]] })).toThrow("lists a case twice");
  });
});

describe("cases an adapter cannot run yet", () => {
  it("are named and never counted as passed", () => {
    const [plain] = GUIDED_CASES;
    const later = { ...plain, id: "followup.later", needs: "follow-ups" as const };
    expect(applicable([plain, later], () => false)).toEqual({ run: [plain], notApplicable: [{ id: "followup.later", needs: "follow-ups" }] });
    expect(applicable([plain, later], () => true)).toEqual({ run: [plain, later], notApplicable: [] });
  });
});

describe("the eval command's flags", () => {
  it("runs the scripted cases at a full bar with no comparison unless told otherwise", () => {
    expect(parseArgs([])).toEqual({ out: "test-results/assistant-evals.json", bar: 1, lane: "scripted", compare: null });
    expect(parseArgs(["--model", "guided", "--compare", "before.json", "--bar", "90", "--out", "after.json"]))
      .toEqual({ out: "after.json", bar: 0.9, lane: "guided", compare: "before.json" });
  });

  it.each([
    [["--compare", "before.json", "--out", "./x/../before.json"]], [["--compare", "test-results/assistant-evals.json"]],
    [["--out", "/tmp/one.json", "--compare", "/tmp/./one.json"]],
  ])("never write the report over the one it is compared with: %j", (argv) => { expect(() => parseArgs(argv)).toThrow("--compare and --out name the same file"); });

  it("see through a link to the same file", () => {
    const folder = mkdtempSync(join(tmpdir(), "assistant-evals-"));
    try {
      const saved = join(folder, "before.json"), link = join(folder, "link.json");
      writeFileSync(saved, "{}");
      symlinkSync(saved, link);
      expect(() => parseArgs(["--compare", saved, "--out", link])).toThrow("name the same file");
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it.each([
    [["--model", "gpt"], "--model must be one of"], [["--model"], "--model needs a value"], [["--compare", "--bar"], "--compare needs a value"],
    [["--compare", " "], "--compare needs a value"], [["--model", "live", "--model", "guided"], "given more than once"], [["--real"], "unknown argument --real"],
  ])("refuses %j", (argv, message) => { expect(() => parseArgs(argv)).toThrow(message); });
});
