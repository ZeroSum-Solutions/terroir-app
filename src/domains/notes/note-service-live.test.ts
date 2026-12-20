// @vitest-environment node
//
// The note write path — Task 5 of the wine page plan.
//
// Live-DB, because the claims worth testing here are about what lands in the
// database: that only CONFIRMED descriptors are written, and that the
// boundary rejects what the page must never store. A mocked client would let
// every one of these pass while writing nothing at all.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over the fixture's variables and
// its verification marker. With none the suite is skipped, and a skip is not a pass.
//
// The author is fixture actor a1, signed in through the shared fixture's ordinary
// JWT client, writing in its own signup restaurant: createNote runs under the
// caller's client, exactly as the composer and the API route call it. The wine is
// written by the same client (RLS permits a member to add a wine) and deleted by it
// in afterAll, which cascades the notes and their descriptors; the fixture's cleanup
// then removes the signup restaurant. What landed is read back through the same
// member client, which RLS lets see every note and descriptor of its restaurant.
// The legacy live helper (src/test/fixtures/legacy-live.ts) supplies the signed-in
// client and checks its scope; this suite inserts no owner rows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyActor, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";
import { createNote } from "./note-service";

const runLive = liveRunRequested();

const AUTHOR: LegacyActor = "a1";

describe.skipIf(!runLive).sequential("createNote (live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let author: LegacySignedIn;
  let restaurantId: string;
  let userId: string;
  let wineId: string | undefined;

  const write = (input: Omit<Parameters<typeof createNote>[3], "wineId">) =>
    createNote(author.client, restaurantId, userId, { wineId: wineId!, ...input });

  async function notesOfWine(): Promise<string[]> {
    const { data, error } = await author.client.from("wine_notes").select("id").eq("wine_id", wineId!);
    expect(error).toBeNull();
    return (data ?? []).map((row) => (row as { id: string }).id);
  }

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    author = await live.signIn(AUTHOR);
    restaurantId = author.restaurantId;
    userId = live.fixture.actors[AUTHOR].id;

    const { data: w, error: wErr } = await author.client.from("wines")
      .insert({ restaurant_id: author.restaurantId, name: "Service Cuvee", producer: "Lane Four Service Estate", size_ml: 750 })
      .select("id").single();
    if (wErr || !w) throw wErr ?? new Error("wine insert failed");
    wineId = (w as { id: string }).id;
  }, 60_000);

  afterAll(async () => {
    try {
      if (wineId) {
        const { error } = await author.client.from("wines").delete().eq("id", wineId);
        if (error) throw error;
      }
    } finally {
      await live?.cleanup();
    }
  }, 60_000);

  it("writes the note and returns its id", async () => {
    const { noteId } = await write({ body: "Tight now, should open up.", score: 90, tastedOn: "2026-09-01", confirmedSlugs: [] });
    const { data, error } = await author.client.from("wine_notes").select("body, score, tasted_on").eq("id", noteId).single();
    expect(error).toBeNull();
    expect(data).toMatchObject({ body: "Tight now, should open up.", score: 90, tasted_on: "2026-09-01" });
  });

  it("writes confirmed descriptors, and marks them confirmed", async () => {
    const { noteId } = await write({ body: "Toasty and tight", score: null, tastedOn: null, confirmedSlugs: ["oaky", "toasty"] });
    const { data } = await author.client.from("wine_note_descriptors")
      .select("descriptor_slug, origin").eq("note_id", noteId).order("descriptor_slug");
    expect(data).toEqual([
      { descriptor_slug: "oaky", origin: "confirmed" },
      { descriptor_slug: "toasty", origin: "confirmed" },
    ]);
  });

  it("never writes an inferred row", async () => {
    // The model's suggestions live in the composer only. An untouched
    // inference is a vote, not a mention, and must never reach a tally.
    const { noteId } = await write({ body: "Smoke and cassis", score: null, tastedOn: null, confirmedSlugs: ["smoky"] });
    const { data: all } = await author.client.from("wine_note_descriptors").select("origin").eq("note_id", noteId);
    // The note's descriptor is visible to this reader, so an empty inferred list is not a blind read.
    expect(all).toEqual([{ origin: "confirmed" }]);
    const { data } = await author.client.from("wine_note_descriptors")
      .select("origin").eq("note_id", noteId).eq("origin", "inferred");
    expect(data).toEqual([]);
  });

  it("deduplicates a slug sent twice rather than failing on the primary key", async () => {
    const { noteId } = await write({ body: "Oak, and more oak", score: null, tastedOn: null, confirmedSlugs: ["oaky", "oaky"] });
    const { data } = await author.client.from("wine_note_descriptors").select("descriptor_slug").eq("note_id", noteId);
    expect(data).toHaveLength(1);
  });

  it("rejects a blank body", async () => {
    await expect(write({ body: "   ", score: null, tastedOn: null, confirmedSlugs: [] })).rejects.toThrow();
  });

  it("rejects a score outside the 50-100 band", async () => {
    await expect(write({ body: "fine", score: 12, tastedOn: null, confirmedSlugs: [] })).rejects.toThrow();
  });

  it("rejects an unknown descriptor slug", async () => {
    // A model that invents a slug would otherwise violate the foreign key at
    // write time, after the note row already exists.
    await expect(write({ body: "fine", score: null, tastedOn: null, confirmedSlugs: ["not-a-real-slug"] })).rejects.toThrow();
  });

  it("does not leave an orphan note when its descriptors fail", async () => {
    const before = await notesOfWine();
    expect(before.length).toBeGreaterThan(0);
    await expect(write({
      body: "will fail on its chips", score: null, tastedOn: null, confirmedSlugs: ["not-a-real-slug"],
    })).rejects.toThrow();
    expect((await notesOfWine()).length).toBe(before.length);
  });
});
