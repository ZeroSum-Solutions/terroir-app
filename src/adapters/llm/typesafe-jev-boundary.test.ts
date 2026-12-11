import { describe, expect, it, vi } from "vitest";
import { createTypeSafeJevClient, type TypeSafeJevChoiceRequest, type TypeSafeJevTransport } from "./typesafe-jev";

const request: TypeSafeJevChoiceRequest = {
  disclosure: "private", state: "Synthetic private stock context",
  question: { id: "classify", instructions: "Use supplied text.", choices: [{ id: "uncertain", description: "Insufficient evidence." }] },
};

describe("JEV privacy and cancellation boundary", () => {
  it("does not send private context without explicit per-call opt-in", async () => {
    const transport = vi.fn<TypeSafeJevTransport>();
    const client = createTypeSafeJevClient({ token: "test-token", transport });
    expect(await client.choose(request)).toMatchObject({ status: "unavailable", reason: "private_context_denied" });
    expect(transport).not.toHaveBeenCalled();
  });
  it("rejects omitted disclosure rather than treating it as public", async () => {
    const transport = vi.fn<TypeSafeJevTransport>();
    const { disclosure: _disclosure, ...unsafe } = request;
    const client = createTypeSafeJevClient({ token: "test-token", transport });
    expect(await client.choose(unsafe as TypeSafeJevChoiceRequest)).toMatchObject({ reason: "invalid_request" });
    expect(transport).not.toHaveBeenCalled();
  });
  it("does not transport pre-aborted requests", async () => {
    const controller = new AbortController(); controller.abort();
    const transport = vi.fn<TypeSafeJevTransport>();
    const client = createTypeSafeJevClient({ token: "test-token", transport });
    expect(await client.choose(request, { signal: controller.signal, allowPrivateContext: true })).toMatchObject({ reason: "caller_aborted" });
    expect(transport).not.toHaveBeenCalled();
  });
  it("resolves caller cancellation even if transport ignores abort", async () => {
    const controller = new AbortController();
    const transport = vi.fn<TypeSafeJevTransport>(() => new Promise(() => undefined));
    const client = createTypeSafeJevClient({ token: "test-token", transport });
    const pending = client.choose(request, { signal: controller.signal, allowPrivateContext: true });
    await Promise.resolve(); controller.abort();
    expect(await pending).toMatchObject({ reason: "caller_aborted" });
    expect(transport.mock.calls[0][1].signal?.aborted).toBe(true);
  });
});
