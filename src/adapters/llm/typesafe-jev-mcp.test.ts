import { describe, expect, it, vi } from "vitest";
import { createJevTools } from "../../../scripts/mcp/jev-tools";
import { createTypeSafeJevClient, TYPESAFE_JEV_MODEL, type TypeSafeJevChoiceRequest, type TypeSafeJevTransport } from "./typesafe-jev";
import { TYPESAFE_JEV_MAX_RESPONSE_BYTES } from "./typesafe-jev-response";
const request: TypeSafeJevChoiceRequest = { disclosure: "private", state: "PRIVATE_FIXTURE_DO_NOT_EXPORT", question: { id: "decision", instructions: "Use only supplied facts.", choices: [{ id: "supported", description: "Supported." }, { id: "uncertain", description: "Insufficient evidence." }] } };
const response = () => new Response(JSON.stringify({ model: TYPESAFE_JEV_MODEL, answers: { decision: { type: "choice", choice: "supported", confidence: 0.9, probabilities: { supported: 0.9, uncertain: 0.1 } } }, usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
const evidence = { revision: "a".repeat(40), disclosure: "private", checks: [{ id: "unit", status: "passed", summary: "Private synthetic check evidence." }] };
function bridge(transport = vi.fn<TypeSafeJevTransport>().mockResolvedValue(response())) {
  return { transport, tools: createJevTools(createTypeSafeJevClient({ token: "TEST_TOKEN_NEVER_LOG", transport })) };
}
const data = (result: Awaited<ReturnType<ReturnType<typeof createJevTools>["call"]>>) => JSON.parse(result.content[0].text);

describe("project-owned bounded JEV MCP surface", () => {
  it("exposes only reviewed choice/evidence tools, no generic evaluate, model or endpoint override", () => {
    expect(bridge().tools.tools.map(({ name }) => name)).toEqual(["jev_choose", "jev_assess_engineering"]);
  });
  it("denies private transport without explicit boolean opt-in and rejects omitted disclosure", async () => {
    const { tools, transport } = bridge();
    for (const input of [{ request }, { request, allowPrivateContext: false }, { request, allowPrivateContext: "true" }]) {
      const result = await tools.call("jev_choose", input);
      expect(result.isError).toBe(true); expect(JSON.stringify(result)).not.toContain(request.state);
    }
    const { disclosure: _disclosure, ...missing } = request;
    expect(data(await tools.call("jev_choose", { request: missing })).reason).toBe("invalid_request");
    expect(transport).not.toHaveBeenCalled();
  });
  it("requires explicit consent per private call and never logs bearer or supplied context", async () => {
    const { tools, transport } = bridge();
    const accepted = await tools.call("jev_choose", { request, allowPrivateContext: true });
    expect(data(accepted).status).toBe("ok"); expect(transport).toHaveBeenCalledTimes(1);
    const denied = await tools.call("jev_choose", { request });
    expect(data(denied).reason).toBe("private_context_denied"); expect(transport).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(accepted)).not.toContain("TEST_TOKEN_NEVER_LOG"); expect(JSON.stringify(accepted)).not.toContain(request.state);
  });
  it("rejects arbitrary model/endpoint fields and old generic evaluation before transport", async () => {
    const { tools, transport } = bridge();
    for (const input of [{ request, model: "jev-preview" }, { request: { ...request, endpoint: "https://attacker.invalid" } }]) {
      expect((await tools.call("jev_choose", input)).isError).toBe(true);
    }
    expect(data(await tools.call("jev_evaluate", { state: "anything" })).reason).toBe("unknown_tool");
    expect(transport).not.toHaveBeenCalled();
  });
  it("keeps failed/unexecuted engineering evidence deterministic and passed private evidence local without consent", async () => {
    const { tools, transport } = bridge();
    for (const status of ["failed", "not_run"]) {
      const result = data(await tools.call("jev_assess_engineering", { evidence: { ...evidence, checks: [{ ...evidence.checks[0], status }] }, allowPrivateContext: true }));
      expect(result.status).toBe(status === "failed" ? "checks_failed" : "incomplete");
      expect(result.authority).toBe("deterministic_checks_only");
    }
    expect(data(await tools.call("jev_assess_engineering", { evidence })).advisory.reason).toBe("private_context_denied");
    expect(transport).not.toHaveBeenCalled();
  });
  it("reuses redirect rejection and withholds provider exception text", async () => {
    const transport = vi.fn<TypeSafeJevTransport>((_url, init) => {
      expect(init.redirect).toBe("error"); throw new Error("SECRET_PROVIDER_PAYLOAD");
    });
    const { tools } = bridge(transport);
    const result = await tools.call("jev_choose", { request: { ...request, disclosure: "public" } });
    expect(data(result).reason).toBe("network"); expect(JSON.stringify(result)).not.toContain("SECRET_PROVIDER_PAYLOAD");
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("bounds request and streamed response sizes through the shared transport", async () => {
    const { tools, transport } = bridge();
    expect(data(await tools.call("jev_choose", { request: { ...request, disclosure: "public", state: "x".repeat(20_000) } })).reason).toBe("request_too_large");
    expect(transport).not.toHaveBeenCalled();
    const oversized = vi.fn<TypeSafeJevTransport>().mockResolvedValue(new Response(new Uint8Array(TYPESAFE_JEV_MAX_RESPONSE_BYTES + 1), { headers: { "content-type": "application/json" } }));
    expect(data(await bridge(oversized).tools.call("jev_choose", { request: { ...request, disclosure: "public" } })).reason).toBe("response_too_large");
  });
  it("passes MCP cancellation into the bounded client even if transport ignores it", async () => {
    const transport = vi.fn<TypeSafeJevTransport>(() => new Promise(() => {}));
    const { tools } = bridge(transport); const controller = new AbortController();
    const pending = tools.call("jev_choose", { request: { ...request, disclosure: "public" } }, controller.signal);
    await Promise.resolve(); controller.abort();
    expect(data(await pending).reason).toBe("caller_aborted");
    expect(transport.mock.calls[0][1].signal?.aborted).toBe(true);
  });
});
