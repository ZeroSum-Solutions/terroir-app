import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import { EXPLAIN_VARIANCE_TOOL, type ExplainVarianceOutput } from "@/domains/agents/tools";
import {
  handleVarianceIntent,
  handleVarianceStep,
  isVarianceQuestion,
  MAX_VARIANCE_REPLY_CHARS,
  VARIANCE_CALL_ID,
} from "./index";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OPEN_AT = "2026-12-20T16:00:00.000000Z";
const CLOSE_AT = "2026-12-20T23:30:00.000000Z";
const VARIANCE_SPEC = { name: EXPLAIN_VARIANCE_TOOL, description: "variance", inputJsonSchema: {} };

function baseInput(overrides: Partial<ModelInput> = {}): ModelInput {
  return {
    context: {
      version: 1,
      actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog", "can_reconcile_pos"], grantRevision: "g1" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" },
      screen: { route: "/pilot/count" },
      conversation: { id: id(12), turn: 1 },
      limits: { maxToolCalls: 6, maxRows: 50, canSeeCost: false },
      policyRevision: "p1",
    },
    tools: [VARIANCE_SPEC],
    messages: [{ role: "user", text: "Why are we short 3 bottles tonight?" }],
    ...overrides,
  };
}

function shortagePayload(): { data: ExplainVarianceOutput; truncated: boolean } {
  return {
    truncated: false,
    data: {
      status: "available",
      posIncluded: true,
      openingAt: OPEN_AT,
      cutoff: CLOSE_AT,
      unmappedCount: 0,
      packages: [{
        status: "available",
        packageId: id(201),
        wineId: id(101),
        label: "Domaine Test · Reserve Pinot · 2021 · 750 ml",
        vintageYear: 2021,
        packageVolumeMl: 750,
        openingMl: 7500,
        expectedMl: 6750,
        countedMl: 4500,
        varianceMl: -2250,
        attributedMl: -1500,
        unexplainedMl: -750,
        linkedCount: 1,
        candidates: [
          { kind: "unmatched_pour", label: "Unlinked pour", attributedMl: -750, evidenceIds: [id(302)] },
          { kind: "void_or_refund", label: "Void or refund", attributedMl: -750, evidenceIds: [id(202)] },
        ],
        citations: [
          { id: id(201), kind: "observation", label: "POS sale", occurredAt: OPEN_AT, detail: "750 ml" },
          { id: id(302), kind: "event", label: "Unlinked pour", occurredAt: OPEN_AT, detail: "750 ml" },
          { id: id(202), kind: "observation", label: "POS void", occurredAt: OPEN_AT, detail: "750 ml" },
        ],
      }],
      topCitations: [],
    },
  };
}

describe("demo-model variance handler", () => {
  it("detects variance and closing-shift questions without false positives on plain stock queries", () => {
    for (const q of [
      "Why are we short 3 bottles?",
      "Explain our closing shift variance",
      "Are there missing bottles tonight?",
      "Can you reconcile tonight's count?",
      "Where is this discrepancy coming from?",
      "Closing shift summary please",
    ]) {
      expect(isVarianceQuestion(q)).toBe(true);
    }
    for (const nonQ of ["What's in stock?", "I counted 4 bottles of Barolo", "What can you do?", ""]) {
      expect(isVarianceQuestion(nonQ)).toBe(false);
    }
  });

  it("emits explain_variance tool call on step 1 (scoping package entity when present)", () => {
    expect(handleVarianceIntent).toBe(handleVarianceStep);
    expect(handleVarianceStep(baseInput())).toEqual({
      kind: "tool",
      callId: VARIANCE_CALL_ID,
      name: EXPLAIN_VARIANCE_TOOL,
      input: {},
    });

    const withEntity = baseInput({
      context: { ...baseInput().context, screen: { route: "/pilot/count", entity: { kind: "package", id: id(201) } } },
    });
    expect(handleVarianceStep(withEntity)).toEqual({
      kind: "tool",
      callId: VARIANCE_CALL_ID,
      name: EXPLAIN_VARIANCE_TOOL,
      input: { packageId: id(201) },
    });

    const withoutTool = handleVarianceStep(baseInput({ tools: [] }));
    expect(withoutTool.kind).toBe("say");
    if (withoutTool.kind === "say") expect(withoutTool.text).toContain("Your account can’t compare counts here");
  });

  it("says what differs, by how much and what may explain it, in plain words without record ids", () => {
    const step = handleVarianceStep(baseInput({
      messages: [
        { role: "user", text: "Why are we short?" },
        { role: "assistant", callId: VARIANCE_CALL_ID, text: JSON.stringify({ tool: EXPLAIN_VARIANCE_TOOL, input: {} }) },
        { role: "tool", callId: VARIANCE_CALL_ID, text: JSON.stringify(shortagePayload()) },
      ],
    }));

    expect(step.kind).toBe("say");
    if (step.kind !== "say") return;
    expect(step.text.length).toBeLessThanOrEqual(MAX_VARIANCE_REPLY_CHARS);
    expect(step.text).toBe([
      "1 wine of 1 differs between the counts on Dec 20, 4:00 PM and Dec 20, 11:30 PM.",
      "- Domaine Test · Reserve Pinot · 2021 · 750 ml: 2,250 ml short. Expected 6,750 ml, counted 4,500 ml.",
      "  May be a pour with no matching sale: 750 ml.",
      "  May be a voided or refunded sale: 750 ml.",
      "  Not explained yet: 750 ml.",
    ].join("\n"));
    expect(step.text).not.toContain(id(302));
  });

  it("answers when no till is connected, when nothing can be compared yet, and when the answer can't be read", () => {
    const reply = (payload: unknown) => {
      const step = handleVarianceStep(baseInput({
        messages: [
          { role: "user", text: "Why are we short?" },
          { role: "assistant", callId: VARIANCE_CALL_ID, text: JSON.stringify({ tool: EXPLAIN_VARIANCE_TOOL, input: {} }) },
          { role: "tool", callId: VARIANCE_CALL_ID, text: JSON.stringify(payload) },
        ],
      }));
      if (step.kind !== "say") throw new Error(`asked again instead of answering: ${step.kind}`);
      return step.text;
    };
    const { data } = shortagePayload(), [pkg] = data.packages;
    const unknown = (reason: string, message = "This wine was counted in more than one part, so expected stock and variance are unavailable.") => ({ status: "unavailable", packageId: pkg.packageId, wineId: pkg.wineId, label: pkg.label, vintageYear: 2021, packageVolumeMl: 750,
      expectedMl: null, countedMl: 4500, varianceMl: null, attributedMl: null, unexplainedMl: null, reason, message, citations: [] });
    expect(reply({ truncated: false, data: { ...data, unmappedCount: null } })).toContain("Sales that aren’t matched to a wine couldn’t be checked.");
    expect(reply({ truncated: false, data: { ...data, status: "unavailable", unmappedCount: null, packages: [] } })).toContain("There’s nothing to compare yet.");
    expect(reply({ truncated: false, data: { ...data, status: "unavailable", packages: [unknown("incomplete_history")] } })).toContain("There’s nothing to compare yet.");
    expect(reply({ truncated: false, data: { ...data, status: "unavailable", posIncluded: false, packages: [unknown("incomplete_history")] } })).toContain("Your account can’t see sales here");
    expect(reply({ truncated: false, data: { ...data, status: "unavailable", packages: [unknown("ambiguous_revision")] } })).toContain("some sales records for this time don’t agree");
    const clash = reply({ truncated: true, data: { ...data, status: "unavailable", unmappedCount: null, packages: [unknown("ambiguous_revision")] } });
    expect(clash).toContain("None of the wines this could read can be compared, because some sales records");
    expect(clash).toContain("Sales that aren’t matched to a wine couldn’t be checked.");
    const cut = reply({ truncated: true, data: { ...data, unmappedCount: 2, status: "unavailable", packages: [unknown("incomplete_history")] } });
    expect(cut).toContain("None of the wines this could read can be compared yet.");
    expect(cut).toContain("2 sales aren’t matched to a wine yet."); expect(cut).toContain("This isn’t everything");
    const crowded = reply({ truncated: false, data: { ...data, packages: [{ ...pkg, label: "L".repeat(5_990) }, { ...pkg, packageId: id(209) }] } });
    expect(crowded).toContain("1 more difference isn’t shown."); expect(crowded.length).toBeLessThanOrEqual(6_000);
    const swap = { kind: "wrong_package_or_vintage", label: "Possible package or vintage swap", attributedMl: 0, evidenceIds: [id(302)] };
    const mixedUp = reply({ truncated: false, data: { ...data, packages: [{ ...pkg, varianceMl: -750, countedMl: 6000, attributedMl: 0, unexplainedMl: -750, candidates: [swap] }] } });
    expect(mixedUp).toContain("  Not explained yet: 750 ml.\n  It’s possible this wine was mixed up with another size or vintage of it during the count. That’s only a guess.");
    expect(mixedUp).not.toMatch(/\b0 ml|May be a different size/);
    const same = { ...pkg, varianceMl: 0, countedMl: 6750, attributedMl: 0, unexplainedMl: 0, candidates: [] };
    const mixed = reply({ truncated: false, data: { ...data, status: "partial", packages: [same, unknown("incomplete_history"), unknown("ambiguous_revision")] } });
    expect(mixed).toContain("Everything that could be compared matches: 1 wine");
    expect(mixed).toContain("1 wine couldn’t be compared: This wine was counted in more than one part.");
    expect(mixed).toContain("1 wine couldn’t be compared, because the sales records for it don’t agree with each other.");
    expect(reply({ truncated: true, data: { ...data, packages: [same] } })).toContain("Every wine this could read and compare matches: 1 wine");
    const cutShort = "Wines counted earlier may be missing from this report.";
    const partial = reply({ truncated: false, data: { ...data, status: "partial", unavailableReason: cutShort, packages: [same] } });
    expect(partial).toContain("Everything that could be compared matches: 1 wine"); expect(partial).toContain(cutShort);
    const undone = "This closing count was undone, so expected stock and variance are unavailable for it.";
    expect(reply({ truncated: false, data: { ...data, status: "unavailable", unavailableReason: undone, packages: [] } }))
      .toContain("There’s nothing to compare yet. This closing count was undone.");
    const reasons = ["No opening.", "No opening.", "Split."].map((message) => unknown("incomplete_history", message));
    const generic = "Reconciliation is unavailable because source history in this window is ambiguous or incomplete.";
    expect(reply({ truncated: false, data: { ...data, status: "unavailable", unavailableReason: `${generic} ${cutShort}`, packages: reasons } }))
      .toContain(`There’s nothing to compare yet. 2 wines couldn’t be compared: No opening. 1 wine couldn’t be compared: Split. ${cutShort}`);
    expect(reply({ truncated: false, data: { surprise: true } })).toBe("The counts couldn’t be compared just now. Ask again in a moment.");
  });

  it("handles refused tool output, missing POS access, and enforces <= 6,000 char ceiling on large payloads", () => {
    const refused = handleVarianceStep(baseInput({
      messages: [
        { role: "user", text: "Check variance" },
        { role: "assistant", callId: VARIANCE_CALL_ID, text: JSON.stringify({ tool: EXPLAIN_VARIANCE_TOOL, input: {} }) },
        { role: "tool", callId: VARIANCE_CALL_ID, text: JSON.stringify({ refused: "forbidden" }) },
      ],
    }));
    expect(refused).toEqual({ kind: "say", text: "Your account can’t compare counts here. Ask the restaurant’s owner if you need it." });
    for (const code of ["cost_hidden", "scope_mismatch", "invalid_context"]) {
      expect(handleVarianceStep(baseInput({
        messages: [
          { role: "user", text: "Check variance" },
          { role: "assistant", callId: VARIANCE_CALL_ID, text: JSON.stringify({ tool: EXPLAIN_VARIANCE_TOOL, input: {} }) },
          { role: "tool", callId: VARIANCE_CALL_ID, text: JSON.stringify({ refused: code }) },
        ],
      })), code).toEqual({ kind: "say", text: "Comparing counts could not be completed for you here. Ask the restaurant’s owner if you need it." });
    }

    const bigPackages = Array.from({ length: 40 }, (_, i) => ({
      ...shortagePayload().data.packages[0],
      packageId: id(500 + i),
      label: `Domaine Extremely Verbose Vineyard Selection Grand Cru Reserve Cuvee ${i} · 2021 · 750 ml`,
    }));
    const bigStep = handleVarianceStep(baseInput({
      messages: [
        { role: "user", text: "Check closing shift variance" },
        { role: "assistant", callId: VARIANCE_CALL_ID, text: JSON.stringify({ tool: EXPLAIN_VARIANCE_TOOL, input: {} }) },
        { role: "tool", callId: VARIANCE_CALL_ID, text: JSON.stringify({ truncated: true, data: { ...shortagePayload().data, packages: bigPackages } }) },
      ],
    }));
    expect(bigStep.kind).toBe("say");
    if (bigStep.kind !== "say") return;
    expect(bigStep.text.length).toBeLessThanOrEqual(6000);
    expect(bigStep.text).toMatch(/\d+ more differences aren’t shown\./);
    expect(bigStep.text).toContain("This isn’t everything");
  });
});
