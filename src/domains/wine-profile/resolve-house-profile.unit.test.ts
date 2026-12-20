// resolveHouseProfile over the rows loadWineNotes reads. What that read returns against a
// real database (the restaurant filter, the descriptor embed with origin, label and
// family) is proven by supabase/tests/wine_profile_house_profile.test.sql; this test
// feeds the same rows, in the shape the embed returns, through the aggregation.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "@/types/database";
import { resolveHouseProfile } from "./resolve-house-profile";

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    auth: { admin: { getUserById: async () => ({ data: { user: { user_metadata: { full_name: "Cellar Lead" } } }, error: null }) } },
  }),
}));

type Row = Record<string, unknown>;

function fakeClient(tables: Record<string, Row[]>): SupabaseClient<Database> {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const result = () => Promise.resolve({ data: rows, error: null });
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        rows = rows.filter((row) => row[column] === value);
        return query;
      },
      order: (column: string, { ascending }: { ascending: boolean }) => {
        rows.sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1));
        return query;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return query;
      },
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
        result().then(onFulfilled, onRejected),
    };
    return query;
  };
  return { from } as unknown as SupabaseClient<Database>;
}

const home = "restaurant-home";
const stranger = "restaurant-stranger";
const author = "user-staff";
const scored = "wine-scored";
const unscored = "wine-unscored";
let clock = 0;
const note = (restaurantId: string, wineId: string, body: string, score: number | null, descriptors: Row[] = []): Row => ({
  id: `note-${++clock}`,
  restaurant_id: restaurantId,
  wine_id: wineId,
  author_user_id: author,
  body,
  score,
  tasted_on: null,
  created_at: `2026-09-0${clock}T12:00:00+00:00`,
  wine_note_descriptors: descriptors,
});
const oaky = { descriptor_slug: "oaky", origin: "confirmed", descriptors: { label: "Oaky", family: "oak" } };
const smoky = { descriptor_slug: "smoky", origin: "inferred", descriptors: { label: "Smoky", family: "oak" } };

const client = fakeClient({
  wine_notes: [
    note(home, scored, "Oak on the finish.", 92, [oaky]),
    note(home, scored, "Vanilla and oak.", 90, [oaky]),
    note(home, scored, "Smoke, maybe.", null, [smoky]),
    note(stranger, scored, "A stranger's palate.", 50),
    note(home, unscored, "No number from me.", null),
    note(home, unscored, "Nor me.", null),
  ],
  memberships: [{ restaurant_id: home, user_id: author }],
});

describe("resolveHouseProfile over the rows loadWineNotes reads", () => {
  it("counts the confirmed descriptor and never the inferred one", async () => {
    const { taste } = await resolveHouseProfile(client, home, scored);
    expect(taste.value.descriptors).toEqual([{ slug: "oaky", label: "Oaky", family: "oak", notes: 2 }]);
    expect(taste.value.descriptors.some((d) => d.slug === "smoky")).toBe(false);
  });

  it("counts only this restaurant's notes in the corpus and the basis", async () => {
    const { taste } = await resolveHouseProfile(client, home, scored);
    expect(taste.value.corpusSize).toBe(3);
    expect(taste.basis).toEqual({ kind: "house", notes: 3 });
  });

  it("keeps the stranger's score out of the house mean", async () => {
    const { score } = await resolveHouseProfile(client, home, scored);
    expect(score!.value).toEqual({ n: 91, scale: 100 });
    expect(score!.basis).toEqual({ kind: "house", notes: 2 });
  });

  it("returns a null score, and no NaN anywhere, when nobody scored the wine", async () => {
    const result = await resolveHouseProfile(client, home, unscored);
    expect(result.score).toBeNull();
    expect(result.taste.value.corpusSize).toBe(2);
    expect(JSON.stringify(result)).not.toContain("NaN");
  });

  it("returns the notes it aggregated, so the page reads wine_notes once", async () => {
    const { notes, taste } = await resolveHouseProfile(client, home, scored);
    expect(notes).toHaveLength(taste.value.corpusSize);
    expect(notes.map((n) => n.body)).not.toContain("A stranger's palate.");
  });
});
