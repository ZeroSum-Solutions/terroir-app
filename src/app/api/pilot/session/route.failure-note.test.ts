// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";

const mocks = vi.hoisted(() => ({ create: vi.fn(), persist: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create,
  createVerifiedSessionClient: async () => ({ client: await mocks.create(), persistSessionCookies: mocks.persist }) }));
vi.mock("@/lib/auth/redirects", () => ({ getAppOrigin: () => "http://terroir.test" }));
import { POST } from "./route";

const USER = { id: "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b", aud: "authenticated", email: "guest@example.test" };
const TOKEN = ["eyJhbGciOiJIUzI1NiJ9", Buffer.from(JSON.stringify({ sub: USER.id, exp: 4102444800 })).toString("base64url"), "c2ln"].join(".");

const sink = memorySink();
const seen: string[] = [];
let auth: Awaited<ReturnType<typeof serve>>;
let route: Awaited<ReturnType<typeof serve>>;
let stop: () => void;
beforeEach(async () => {
  sink.records.length = 0;
  seen.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  stop = observePilotFailures(sink);
  auth = await serve((incoming) => {
    const path = (incoming.url ?? "").split("?")[0].split("/").at(-1) ?? "";
    seen.push(path);
    if (path === "token") return Response.json({ access_token: TOKEN, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, user: USER });
    return path === "user" ? new Response("private", { status: 502 }) : Response.json({});
  });
  route = await serve(() => POST(new Request("http://terroir.test/api/pilot/session", { method: "POST",
    headers: { origin: "http://terroir.test" }, body: JSON.stringify({ email: USER.email, password: "synthetic" }) })));
  mocks.create.mockResolvedValue(createClient(auth.origin, "synthetic-key", { auth: { persistSession: false, autoRefreshToken: false } }));
});
afterEach(async () => { stop(); await route.close(); await auth.close(); vi.restoreAllMocks(); });

it("names the failed account check, although signing out worked afterwards", async () => {
  expect((await fetch(`${route.origin}/api/pilot/session`, { method: "POST" })).status).toBe(503);
  expect(seen).toEqual(["token", "user", "logout"]);
  expect(mocks.persist).not.toHaveBeenCalled();
  expect(sink.records).toMatchObject([{ route: "/api/pilot/session", errorName: "AuthRetryableFetchError", errorCode: "HTTP_502" }]);
});
