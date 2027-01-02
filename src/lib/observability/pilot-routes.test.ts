// @vitest-environment node
import { readdirSync } from "node:fs";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stubAppEnvironment, TOKEN_HASH } from "@/app/api/pilot/session/recovery/recovery.fixtures.test-helper";
import { bottleRequestSchema } from "@/domains/pilot/bottles/port";
import { clubsRequestSchema, eventsRequestSchema } from "@/domains/pilot/clubs/port";
import { createAccountSchema, MEMBER_CONSENT } from "@/domains/pilot/people/port";
import { safetyRequestSchema } from "@/domains/pilot/safety/port";
import { storageRequestSchema } from "@/domains/pilot/storage/port";
import { feedRequestSchema } from "@/domains/pilot/feed/port";
import { inboxRequestSchema } from "@/domains/pilot/inbox/port";
import { learnRequestSchema } from "@/domains/pilot/learn/port";
import { marketRequestSchema } from "@/domains/pilot/market/port";
import { producerRequestSchema } from "@/domains/pilot/producers/port";
import { reviewsRequestSchema } from "@/domains/pilot/reviews/port";
import { storyRequestSchema } from "@/domains/pilot/story/port";
import { winesRequestSchema } from "@/domains/pilot/wines/port";
import { AGE_RULE } from "@/lib/pilot/age-contract";
import { observePilotFailures, REFERENCE_HEADER } from "./failure-observer";
import { memorySink } from "./failure-report";
import { serve } from "./observed-server.test-helper";

/** Every pilot route handler, forced to fail where it opens its session, through a real HTTP server. */
const SECRETS = ["guest@example.test", "sk-synthetic-token", "1234.56"];
const fail = vi.hoisted(() => vi.fn(() => Promise.reject(Object.assign(new Error("guest@example.test sk-synthetic-token 1234.56"),
  { name: "AuthRetryableFetchError", code: "sk-synthetic-token" }))));
vi.mock("@/lib/supabase/server", () => ({
  createClient: fail, createVerifiedSessionClient: fail, createClientWithTransport: fail,
}));
/** The password reset steps use the Auth client that keeps no session. */
vi.mock("@/lib/auth/stateless-client", () => ({ createStatelessAuthClient: () => {
  fail().catch(() => {});
  throw Object.assign(new Error("guest@example.test sk-synthetic-token 1234.56"), { name: "AuthRetryableFetchError", code: "sk-synthetic-token" });
} }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/redirects", () => ({ getAppOrigin: () => "http://terroir.test" }));

const ID = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const ROOT = path.join(process.cwd(), "src/app/api/pilot");
const routes = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((file) => path.basename(file) === "route.ts").map((file) => path.dirname(file)).sort();
type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;
const handlers = new Map<string, Handler>();
const sink = memorySink();
let server: Awaited<ReturnType<typeof serve>>;
let stop: () => void;

/** What a handler needs before it opens a session; every other one opens it first. */
const QUERY: Record<string, string> = {
  "GET people": "?view=me", "GET safety": "?view=blocks", "GET team": `?businessId=${ID}`, "GET setup/venue-settings": `?businessId=${ID}&venueId=${ID}`,
  "GET wines": "?view=mine", "GET clubs": "?view=mine", "GET clubs/events": "?view=my_notes", "GET feed": "?view=latest", "GET inbox": "?view=counts", "GET learn": "?view=lessons", "GET producers": "?view=mine", "GET reviews": `?view=totals&wineIds=${ID}`, "GET market": "?view=browse", "GET story": "?view=watched", "GET storage": `?view=units&tenantId=${ID}`, "GET bottles": `?view=bottle&id=${ID}`,
};
const SESSION = JSON.stringify({ email: "guest@example.test", password: "synthetic" });
const BODY: Record<string, string> = {
  "POST account/password": JSON.stringify({ accountId: ID, currentPassword: "synthetic-old", newPassword: "synthetic-new", confirmation: "synthetic-new" }),
  "POST age": JSON.stringify({ oldEnough: true, ruleVersion: AGE_RULE.version }),
  "POST people": JSON.stringify(createAccountSchema.parse({
    version: 1, kind: "create_account", email: "guest@example.test", password: "synthetic-password", handle: "example_person", displayName: "Example person",
    age: { oldEnough: true, ruleVersion: AGE_RULE.version, country: "US" }, consent: { agreed: true, version: MEMBER_CONSENT.version },
  })),
  "POST safety": JSON.stringify(safetyRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "block", memberId: ID } })),
  "POST wines": JSON.stringify(winesRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "add_vintage", wineId: ID, vintage: 2015 } })),
  "POST clubs": JSON.stringify(clubsRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "leave_club", clubId: ID } })),
  "POST clubs/events": JSON.stringify(eventsRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "delete_note", noteId: ID } })),
  "POST feed": JSON.stringify(feedRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "delete_post", postId: ID } })),
  "POST inbox": JSON.stringify(inboxRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "leave", chatId: ID, onlyRequest: false } })),
  "POST learn": JSON.stringify(learnRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "unfinish", lessonId: ID } })),
  "POST market": JSON.stringify(marketRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "answer_enquiry", enquiryId: ID } })),
  "POST reviews": JSON.stringify(reviewsRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "delete_price", priceId: ID } })),
  "POST producers": JSON.stringify(producerRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "leave", pageId: ID, placeId: ID, endTeam: false } })),
  "POST story": JSON.stringify(storyRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "watch", wineId: ID } })),
  "POST storage": JSON.stringify(storageRequestSchema.parse({ version: 1, accountId: ID, tenantId: ID, operationKey: ID, command: { kind: "delete_unit", unitId: ID, expectedVersion: 1, takesOut: 0 } })),
  "POST bottles": JSON.stringify(bottleRequestSchema.parse({ version: 1, accountId: ID, operationKey: ID, command: { kind: "close", bottleId: ID, expectedVersion: 1 } })),
  "POST session/recovery": JSON.stringify({ email: "guest@example.test" }),
  "POST session/recovery/password": JSON.stringify({ tokenHash: TOKEN_HASH, password: "synthetic", confirm: "synthetic" }),
};

/** The consumer routes, which may answer "not ready" until their lane connects them. No other route may. */
const CONSUMER = new Set(["bottles", "clubs", "clubs/events", "feed", "inbox", "label", "learn", "market", "media", "people", "producers", "reviews", "safety", "storage", "story", "wines"]);
/** Opens no session, because it keeps a visitor's own answer. It fails where it signs: this file sets no secret for it. */
const NO_SESSION: Record<string, string> = { "POST age": "AGE_CHECK_NOT_CONFIGURED" };

async function answer(incoming: IncomingMessage): Promise<Response> {
  const url = new URL(incoming.url ?? "/", "http://terroir.test");
  const route = url.pathname.replace("/api/pilot/", "").replace(ID, "[id]");
  const handler = handlers.get(`${incoming.method} ${route}`);
  if (!handler) return new Response(null, { status: 404 });
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  return handler(new Request(url, { method: incoming.method, headers: { origin: "http://terroir.test" },
    ...(body.length > 0 ? { body } : {}) }), { params: Promise.resolve({ id: ID }) });
}

beforeAll(async () => {
  stubAppEnvironment();
  for (const route of routes) {
    const loaded = await import(/* @vite-ignore */ path.join(ROOT, route, "route.ts")) as Record<string, unknown>;
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
      if (typeof loaded[method] === "function") handlers.set(`${method} ${route}`, loaded[method] as Handler);
    }
  }
  stop = observePilotFailures(sink);
  server = await serve(answer);
});
afterAll(async () => { vi.unstubAllEnvs(); stop(); await server.close(); });
beforeEach(() => { sink.records.length = 0; vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("every pilot route", () => {
  it("is loaded", () => { expect(handlers.size).toBeGreaterThanOrEqual(routes.length); });

  it.each(routes)("%s reports one failure per method, with its reference in the header", async (route) => {
    const methods = [...handlers.keys()].filter((key) => key.endsWith(` ${route}`));
    expect(methods).not.toEqual([]);
    for (const key of methods) {
      sink.records.length = 0;
      fail.mockClear();
      const method = key.split(" ")[0];
      const response = await fetch(`${server.origin}/api/pilot/${route.replace("[id]", ID)}${QUERY[key] ?? ""}`,
        { method, ...(method === "POST" ? { body: BODY[key] ?? SESSION } : {}) });
      expect(response.status, `${key}: open the session before you check the query or the body`).toBe(503);
      expect(sink.records, key).toHaveLength(1);
      const body = await response.text();
      // A consumer stub opens no session, so it has no error to note. A handler that opened one must note what it caught.
      const stub = CONSUMER.has(route) && sink.records[0].errorCode === "NOT_READY" && fail.mock.calls.length === 0;
      if (stub) expect(JSON.parse(body), key).toEqual({ code: "not_ready", message: "This part of Terroir is not ready yet." });
      expect(sink.records[0].errorName, `${key}: call noteFailure(error) in the catch that answers 503`).toBe(stub || key in NO_SESSION ? "HandledFailureError" : "AuthRetryableFetchError");
      if (key in NO_SESSION) expect([sink.records[0].errorCode, fail.mock.calls.length], key).toEqual([NO_SESSION[key], 0]);
      expect(sink.records[0]).toMatchObject({ reference: response.headers.get(REFERENCE_HEADER),
        route: `/api/pilot/${route}`, operation: method });
      const output = JSON.stringify(sink.records) + JSON.stringify([...response.headers]) + body;
      for (const secret of [...SECRETS, ID]) expect(output, key).not.toContain(secret);
    }
  });
});
