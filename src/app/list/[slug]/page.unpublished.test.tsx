import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/supabase/config", () => {
  const config = () => ({ url: "https://example.supabase.co", publishableKey: "key" });
  return { getSupabasePublicConfig: config, requireSupabasePublicConfig: config, isProductionRuntime: () => false };
});
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));

const pages = { list: await import("./page"), print: await import("./print/page") };
const params = Promise.resolve({ slug: "dinner" });

/** A database that holds one list and answers only for the filters it is asked with. */
function serve(row: Record<string, unknown>) {
  let matches = true;
  const query = {
    select: () => query,
    eq: (column: string, value: unknown) => { matches &&= row[column] === value; return query; },
    single: async () => (matches ? { data: row, error: null } : { data: null, error: { code: "PGRST116" } }),
  };
  mocks.createClient.mockReturnValue({ from: () => { matches = true; return query; } });
}

describe.each(Object.entries(pages))("a list that keeps its address while unpublished: %s page", (_name, page) => {
  const list = { slug: "dinner", name: "Secret dinner", template: "classic", theme: null, updated_at: "2026-10-11T12:00:00Z", restaurant_id: "r1", show_bin_codes: false, restaurants: { name: "Example", eightysix_strategy: "hide", logo_url: null }, wine_list_sections: [] };
  beforeEach(() => mocks.createClient.mockReset());

  it("is not found by guests, and its name isn't given away", async () => {
    serve({ ...list, is_published: false });
    await expect(page.default({ params })).rejects.toThrow("not found");
    expect(JSON.stringify(await page.generateMetadata({ params }))).not.toContain("Secret");
  });
  it("opens once it is published", async () => {
    serve({ ...list, is_published: true });
    await expect(page.default({ params })).resolves.toBeTruthy();
    expect(JSON.stringify(await page.generateMetadata({ params }))).toContain("Secret");
  });
});
