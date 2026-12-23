// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";
import { fakeTools, scriptedModel } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN } from "./turn-route.test-helper";

const mocks = vi.hoisted(() => ({ create: vi.fn(), assistant: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create, createClientWithTransport: vi.fn() }));
vi.mock("./assistant", () => ({ resolveTurnAssistant: mocks.assistant }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));
import { POST } from "./route";

const sink = memorySink();
let database: Awaited<ReturnType<typeof serve>>;
let route: Awaited<ReturnType<typeof serve>>;
let stop: () => void;
beforeEach(async () => {
  sink.records.length = 0;
  stop = observePilotFailures(sink);
  database = await serve((incoming) => new Response("", { status: incoming.url === "/complete" ? 200 : 502 }));
  route = await serve(() => POST(new Request("http://terroir.test/api/pilot/agent/turn", { method: "POST", body: JSON.stringify(FIRST_TURN) })));
});
afterEach(async () => { stop(); await route.close(); await database.close(); });

it("names the call that failed the turn, although marking the turn failed worked afterwards", async () => {
  const call = async (path: string) => { await (await fetch(database.origin + path)).text(); };
  const store = resetConversationStore();
  const complete = store.complete.getMockImplementation()!;
  store.complete.mockImplementation(async (...args) => { await call("/complete"); return complete(...args); });
  mocks.create.mockResolvedValue(fakeScopeClient());
  mocks.assistant.mockReturnValue({ model: scriptedModel([]), tools: fakeTools(),
    buildContext: async () => { await call("/context"); throw new Error("private"); } });
  expect((await fetch(`${route.origin}/api/pilot/agent/turn`, { method: "POST" })).status).toBe(503);
  expect(store.complete).toHaveBeenCalledTimes(1);
  expect(sink.records).toMatchObject([{ route: "/api/pilot/agent/turn", errorName: "Error", errorCode: "HTTP_502" }]);
});
