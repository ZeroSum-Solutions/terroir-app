import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const requireRole = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/auth", () => ({ requireRole }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
import { DELETE, POST } from "./route";

type Row = { slug: string | null; restaurant_id: string; is_published?: boolean };
/** The list as stored, whether its slug is taken elsewhere, and every update sent. */
let stored: Row | null, taken: boolean, updates: Record<string, unknown>[], generated: { data: string | null; error: unknown };
/** What happens to an update: the rows it changed, as the database then has them, or its error. */
let write: (values: Record<string, unknown>) => { data: Row[] | null; error: unknown };
function client() {
  const chain = (table: string) => {
    const query = {
      select: () => query, eq: () => query, neq: () => query,
      single: async () => ({ data: table === "restaurants" ? { name: "Example Bistro" } : stored, error: null }),
      maybeSingle: async () => ({ data: taken ? { id: "list-b" } : null, error: null }),
      update: (values: Record<string, unknown>) => { updates.push(values); const answer = write(values); const done = { eq: () => done, select: () => done, then: (resolve: (value: unknown) => void) => resolve(answer) }; return done; },
    };
    return query;
  };
  return { from: chain, rpc: async () => generated };
}
const publish = (body?: unknown) => POST(new Request("http://localhost/api/wine-lists/list-a/publish", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }) as NextRequest,
  { params: Promise.resolve({ id: "list-a" }) });
const unpublish = () => DELETE(new Request("http://localhost/api/wine-lists/list-a/publish", { method: "DELETE" }) as NextRequest, { params: Promise.resolve({ id: "list-a" }) });

beforeEach(() => {
  stored = { slug: null, restaurant_id: "restaurant-A" }; taken = false; updates = []; generated = { data: "example-bistro", error: null };
  write = (values) => { stored = { ...stored!, ...values }; return { data: [stored], error: null }; };
  requireRole.mockResolvedValue({ supabase: client(), restaurantId: "restaurant-A", user: { id: "u1" } });
});

describe("publishing a wine list", () => {
  it("publishes under the slug given, the one stored, or one made from the restaurant's name", async () => {
    expect(await (await publish({ slug: " Dinner " })).json()).toEqual({ slug: "dinner" });
    stored!.slug = null; expect(await (await publish()).json()).toEqual({ slug: "example-bistro" });
    stored!.slug = "bar"; expect(await (await publish({})).json()).toEqual({ slug: "bar" });
    expect(updates.map((values) => [values.is_published, values.slug])).toEqual([[true, "dinner"], [true, "example-bistro"], [true, "bar"]]);
  });

  it("refuses a slug guests could not open, given now or stored before, and publishes nothing", async () => {
    const refused = async (body?: unknown) => { const answer = await publish(body); expect(answer.status).toBe(422); return (await answer.json()).error.message; };
    expect(await refused({ slug: "ab" })).toBe("Slug must be at least 3 characters."); expect(await refused({ slug: ".." })).toBe("Slug must contain only lowercase letters, numbers, and hyphens.");
    stored!.slug = "ab"; expect(await refused()).toBe("Slug must be at least 3 characters."); expect(updates).toEqual([]);
  });

  it("publishes again under the address the list already has, whatever today's rules say about a new one", async () => {
    for (const slug of ["-abc", "Winter Menu", "a".repeat(60)]) {
      stored!.slug = slug;
      for (const body of [undefined, {}, { slug }]) expect(await (await publish(body)).json(), slug).toEqual({ slug });
    }
    stored!.slug = "dinner"; expect((await publish({ slug: "-abc" })).status).toBe(422);
  });

  it.each([[{ data: null, error: { message: "x" } }], [{ data: null, error: null }], [{ data: "ab", error: null }]])("publishes nothing when no usable address could be made: %j", async (answer) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    generated = answer;
    const response = await publish(); expect(response.status).toBe(500);
    expect((await response.json()).error.message).toBe("An address for this list couldn't be made, so it isn't published. Type one and try again."); expect(updates).toEqual([]);
  });

  it("keeps the address through unpublishing, so the list can be published at it again", async () => {
    generated = { data: "-abc", error: null };
    expect(await (await publish()).json()).toEqual({ slug: "-abc" });
    expect((await unpublish()).status).toBe(200); expect(stored).toMatchObject({ is_published: false, slug: "-abc" });
    expect(await (await publish({ slug: "-abc" })).json()).toEqual({ slug: "-abc" }); expect(stored).toMatchObject({ is_published: true, slug: "-abc" });
  });

  it("never says a list is published, or unpublished, when it was deleted meanwhile", async () => {
    stored!.slug = "dinner"; write = () => ({ data: [], error: null });
    for (const answer of [await publish(), await unpublish()]) { expect(answer.status).toBe(404); expect(await answer.json()).not.toHaveProperty("slug"); }
  });

  it.each([{ is_published: false }, { slug: "other" }])("never says a list is published when the row it changed says otherwise: %j", async (change) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stored!.slug = "dinner"; write = (values) => ({ data: [{ ...stored!, ...values, ...change }], error: null });
    expect((await publish()).status).toBe(500);
  });

  it("says an address is taken when another restaurant has it", async () => {
    write = () => ({ data: null, error: { code: "23505", message: "duplicate key" } });
    const answer = await publish({ slug: "dinner" }); expect(answer.status).toBe(409);
    expect((await answer.json()).error.message).toBe("This address is already in use. Choose another one.");
  });

  it("refuses a slug another list of the restaurant has", async () => {
    taken = true; expect((await publish({ slug: "dinner" })).status).toBe(409); expect(updates).toEqual([]);
  });
});
