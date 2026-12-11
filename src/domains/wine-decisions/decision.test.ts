import { describe, expect, it, vi } from "vitest";
import { TYPESAFE_JEV_MODEL, type TypeSafeJevClient, type TypeSafeJevResult } from "@/adapters/llm/typesafe-jev";
import { evaluateWineDecision, type WineDecisionInput } from "./decision";
import { assessEngineeringEvidence, type EngineeringEvidence } from "./engineering";

const input: WineDecisionInput = {
  task: "wine_classification", disclosure: "public", query: "Which wine style fits?",
  evidence: [{ key: "style", value: "dry red", sourceId: "synthetic_fixture" }],
  candidates: [{ id: "red", description: "Dry red wine." }, { id: "white", description: "White wine." }],
};
const result = (choice = "red", probability = 0.9): TypeSafeJevResult => ({
  status: "ok", model: TYPESAFE_JEV_MODEL, answerKey: "wine_classification", choice,
  confidence: probability, probabilities: { [choice]: probability, uncertain: 1 - probability },
  usage: { inputTokens: 1, outputTokens: 1 }, elapsedMs: 25, cost: { status: "unknown", reason: "no_verified_rate" },
});
const client = (reply = result()): TypeSafeJevClient => ({ choose: vi.fn().mockResolvedValue(reply) });
const evidence: EngineeringEvidence = {
  revision: "a".repeat(40), disclosure: "private",
  checks: [{ id: "unit", status: "passed", summary: "12 assertions passed; no skips." }],
};

describe("wine decision packs", () => {
  it("returns a sourced finite-choice recommendation with an abstention option", async () => {
    const provider = client();
    expect(await evaluateWineDecision(provider, input)).toMatchObject({ status: "recommendation", candidateId: "red" });
    const [request] = vi.mocked(provider.choose).mock.calls[0];
    expect(request.question.choices.at(-1)?.id).toBe("uncertain");
    expect(request.state).toEqual({ query: input.query, evidence: input.evidence });
  });
  it("requires explicit opt-in for private wine/context data before any provider call", async () => {
    const provider = client();
    expect(await evaluateWineDecision(provider, { ...input, disclosure: "private" })).toMatchObject({ reason: "private_context_denied" });
    expect(provider.choose).not.toHaveBeenCalled();
    await evaluateWineDecision(provider, { ...input, disclosure: "private" }, { allowPrivateContext: true });
    expect(provider.choose).toHaveBeenCalledTimes(1);
  });
  it("abstains on conflicting sourced facts without asking a model to resolve them", async () => {
    const provider = client();
    const conflict = { ...input, evidence: [...input.evidence, { key: "style", value: "sweet white", sourceId: "another_fixture" }] };
    expect(await evaluateWineDecision(provider, conflict)).toMatchObject({ status: "manual_review", reason: "conflicting_evidence" });
    expect(provider.choose).not.toHaveBeenCalled();
  });
  it.each(["uncertain", "low_confidence"])("retains %s for review", async (reason) => {
    const reply = reason === "uncertain" ? result("uncertain") : result("red", 0.55);
    expect(await evaluateWineDecision(client(reply), input)).toMatchObject({ status: "manual_review", reason });
  });
  it("rejects malformed tasks, missing evidence and unauthorized candidate IDs", async () => {
    const provider = client();
    for (const malformed of [{ ...input, task: "write_stock" }, { ...input, evidence: [] }, { ...input, candidates: [input.candidates[0], input.candidates[0]] }]) {
      expect(await evaluateWineDecision(provider, malformed as WineDecisionInput)).toMatchObject({ status: "unavailable" });
    }
    expect(provider.choose).not.toHaveBeenCalled();
    expect(await evaluateWineDecision(client(result("invented")), input)).toMatchObject({ reason: "schema_mismatch" });
  });
  it("rejects malformed probability/confidence evidence defensively", async () => {
    const valid = result();
    if (valid.status !== "ok") throw new Error("invalid fixture");
    for (const malformed of [{ ...valid, confidence: NaN }, { ...valid, probabilities: { red: Infinity } }]) {
      expect(await evaluateWineDecision(client(malformed), input)).toMatchObject({ reason: "schema_mismatch" });
    }
  });
  it("passes cancellation to the provider and propagates unavailability", async () => {
    const provider = client({ status: "unavailable", reason: "caller_aborted", elapsedMs: 0 });
    const controller = new AbortController();
    expect(await evaluateWineDecision(provider, input, { signal: controller.signal })).toMatchObject({ reason: "caller_aborted" });
    expect(vi.mocked(provider.choose).mock.calls[0][1]?.signal).toBe(controller.signal);
  });
});

describe("engineering evidence triage", () => {
  it("never lets a model promote failed or skipped checks", async () => {
    const provider = client(result("consistent"));
    for (const status of ["failed", "not_run"] as const) {
      expect(await assessEngineeringEvidence(provider, { ...evidence, checks: [{ ...evidence.checks[0], status }] })).toMatchObject({ status: status === "failed" ? "checks_failed" : "incomplete", authority: "deterministic_checks_only" });
    }
    expect(provider.choose).not.toHaveBeenCalled();
  });
  it("keeps recorded evidence separate from a model advisory and explicit egress opt-in", async () => {
    const provider = client(result("uncertain"));
    expect(await assessEngineeringEvidence(provider, evidence)).toMatchObject({ status: "checks_passed", advisory: { reason: "private_context_denied" } });
    expect(provider.choose).not.toHaveBeenCalled();
    expect(await assessEngineeringEvidence(provider, evidence, { allowPrivateContext: true })).toMatchObject({ status: "checks_passed", authority: "deterministic_checks_only", advisory: { status: "manual_review" } });
  });
  it("rejects missing revision and duplicate checks before transport", async () => {
    const provider = client();
    for (const malformed of [{ ...evidence, revision: "main" }, { ...evidence, checks: [...evidence.checks, ...evidence.checks] }]) {
      expect(await assessEngineeringEvidence(provider, malformed)).toMatchObject({ status: "invalid" });
    }
    expect(provider.choose).not.toHaveBeenCalled();
  });
});
