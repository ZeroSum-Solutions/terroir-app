// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));
import { GET } from "@/app/api/pilot/receiving/history/route";

const ID = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const HTML = "<html><body>private gateway page</body></html>";

const sink = memorySink();
let route: Awaited<ReturnType<typeof serve>>;
let database: Awaited<ReturnType<typeof serve>>;
let answer: (table: string) => Response;
let stop: () => void;
beforeEach(async () => {
  sink.records.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  stop = observePilotFailures(sink);
  database = await serve((incoming) => answer(new URL(incoming.url ?? "/", "http://database.test").pathname.split("/").at(-1) ?? ""));
  route = await serve((incoming) => GET(new Request(new URL(incoming.url ?? "/", "http://terroir.test"))));
  // The real database client over a real connection; only the signed-in person is given.
  const client = createClient(database.origin, "synthetic-key", { auth: { persistSession: false, autoRefreshToken: false } });
  vi.spyOn(client.auth, "getUser").mockResolvedValue({ data: { user: { id: ID } }, error: null } as never);
  mocks.create.mockResolvedValue(client);
});
afterEach(async () => { stop(); await route.close(); await database.close(); vi.restoreAllMocks(); });

/** Each read of `resolvePilotScope` fails in its own way, and the record must tell them apart. */
describe("a failed read in shared scope code", () => {
  it.each([
    ["a gateway that answers with a page", () => new Response(HTML, { status: 502 }), "UnknownError", "HTTP_502"],
    ["a refusal from the database", () => Response.json({ code: "42501", message: "private" }, { status: 403 }), "DatabaseError", "42501"],
    ["rows that do not match their schema", () => Response.json([{ id: 1 }]), "HandledFailureError", "DATA_SHAPE_INVALID"],
    ["fewer rows than were counted", () => Response.json([], { headers: { "Content-Range": "*/3" } }), "HandledFailureError", "SCOPE_READ_INCOMPLETE"],
  ])("names %s", async (_, failed, errorName, errorCode) => {
    answer = (table) => table === "scope_grants" ? failed() : Response.json([]);
    const response = await fetch(`${route.origin}/api/pilot/receiving/history`);
    expect(response.status).toBe(503);
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]).toMatchObject({ route: "/api/pilot/receiving/history", errorName, errorCode });
    expect(JSON.stringify(sink.records)).not.toContain("private");
  });
});
