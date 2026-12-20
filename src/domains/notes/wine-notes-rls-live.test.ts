// @vitest-environment node
//
// Cross-tenant containment for wine_notes — migration 0148.
//
// THE DEFECT THIS SUITE EXISTS TO PREVENT
// wine_notes.wine_id is `references public.wines(id) on delete cascade`, and
// Postgres FK cascades run as the table owner and BYPASS RLS entirely. A
// policy that gated only on membership of the row's own restaurant — which is
// the obvious way to write it, and the way stock_adjustments and
// bottle_closeouts were written before 0136 — would let a member of tenant B
// insert a perfectly compliant row (restaurant_id = B, author = themselves)
// naming tenant A's wine_id. When tenant A later deleted that wine for their
// own reasons, the cascade would silently destroy tenant B's note. Tenant A
// cannot see what they destroyed; tenant B is never told.
//
// A tasting note is not recoverable. It is prose somebody typed once.
//
// The boundary being tested IS row-level security, so a mocked client proves
// nothing here — only a real Postgres enforcing a real policy against a real
// signed-in JWT can.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over the fixture's variables and
// its verification marker. With none the suite is skipped, and a skip is not a pass.
//
// Tenants are the signup restaurants of two fixture actors (a1 is tenant A, b1 is
// tenant B), each signed in through the shared fixture's ordinary JWT client. Each
// tenant writes its own wine and note through its own client, which RLS permits;
// those rows go with the wines, deleted by their owners in afterAll, and then with
// the signup restaurants in the fixture's cleanup. The global canonical wine and the
// reference note, which no tenant may write, go in through the owner session of the
// legacy live helper (src/test/fixtures/legacy-live.ts), which deletes them and
// recounts. Their synthetic keys are in this lane's block, 999999200 to 999999299.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyActor, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";

const runLive = liveRunRequested();

const TENANT_A: LegacyActor = "a1";
const TENANT_B: LegacyActor = "b1";
/** Synthetic uuids carrying this lane's keys in their last twelve digits. */
const laneId = (key: number) => `00000000-0000-4000-8000-000${key}`;
const canonicalId = laneId(999999201);
const referenceNoteId = laneId(999999202);

describe.skipIf(!runLive).sequential("wine_notes cross-tenant containment (live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let tenantA: LegacySignedIn;
  let tenantB: LegacySignedIn;
  let userAId: string;
  let userBId: string;
  let wineA: string | undefined;
  let wineB: string | undefined;
  let noteA: string;

  async function insertWine(user: LegacySignedIn, name: string): Promise<string> {
    const { data, error } = await user.client.from("wines")
      .insert({ restaurant_id: user.restaurantId, name, producer: "Lane Four Notes Estate", size_ml: 750 })
      .select("id").single();
    if (error || !data) throw error ?? new Error(`failed to insert ${name}`);
    return (data as { id: string }).id;
  }

  async function deleteWine(user: LegacySignedIn, id: string | undefined): Promise<void> {
    if (!id) return;
    const { error } = await user.client.from("wines").delete().eq("id", id);
    if (error) throw error;
  }

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    tenantA = await live.signIn(TENANT_A);
    tenantB = await live.signIn(TENANT_B);
    userAId = live.fixture.actors[TENANT_A].id;
    userBId = live.fixture.actors[TENANT_B].id;
    expect(tenantA.restaurantId).not.toBe(tenantB.restaurantId);

    wineA = await insertWine(tenantA, "Tenant A Cuvee");
    wineB = await insertWine(tenantB, "Tenant B Cuvee");

    // A note tenant A owns, so the read and delete tests have something B must NOT reach.
    const { data: nA, error: nAErr } = await tenantA.client.from("wine_notes").insert({
      restaurant_id: tenantA.restaurantId, wine_id: wineA, author_user_id: userAId,
      body: "Tenant A's private note.",
    }).select("id").single();
    if (nAErr || !nA) throw nAErr ?? new Error("failed to insert tenant A note");
    noteA = (nA as { id: string }).id;

    // Every volatile default is set to a literal, so a run stopped before its cleanup
    // leaves an exact twin that the next run adopts instead of a row it must refuse.
    live.insert("canonical_wines", "id", [{
      id: canonicalId,
      producer: "Lane Four Notes Estate",
      cuvee: "Reference Probe 999999201",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    }]);
    // Sourced by the ingestion job in production; the owner session stands in for it.
    live.insert("wine_reference_notes", "id", [{
      id: referenceNoteId,
      canonical_wine_id: canonicalId,
      vintage: 2019,
      source_kind: "producer",
      source_name: "Lane Four Notes Estate",
      source_url: "https://example.invalid/sheet",
      fetched_at: "2026-01-01T00:00:00Z",
      body: "Sourced by the ingestion job.",
    }]);
  }, 60_000);

  afterAll(async () => {
    // Each owner deletes its own wine: the cascade takes the notes with it, and the
    // fixture's cleanup then removes the signup restaurants.
    try {
      if (tenantA) await deleteWine(tenantA, wineA);
      if (tenantB) await deleteWine(tenantB, wineB);
    } finally {
      await live?.cleanup();
    }
  }, 60_000);

  it("refuses a note naming another tenant's wine", async () => {
    const { error } = await tenantB.client.from("wine_notes").insert({
      restaurant_id: tenantB.restaurantId,
      wine_id: wineA, // tenant A's wine — the whole point
      author_user_id: userBId,
      body: "Should never land.",
    });

    // Every other clause is satisfied: B is a member of B, and the author is
    // genuinely B. Only the wine-ownership clause can reject this.
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/row-level security|violates/i);
  });

  it("allows a note on the tenant's own wine", async () => {
    const { error } = await tenantB.client.from("wine_notes").insert({
      restaurant_id: tenantB.restaurantId,
      wine_id: wineB,
      author_user_id: userBId,
      body: "Tight now, should open up.",
    });
    expect(error).toBeNull();
  });

  it("refuses a note attributed to somebody else", async () => {
    const { error } = await tenantB.client.from("wine_notes").insert({
      restaurant_id: tenantB.restaurantId,
      wine_id: wineB,
      author_user_id: userAId, // not the signed-in user
      body: "Putting words in another mouth.",
    });
    expect(error).not.toBeNull();
  });

  it("cannot read another tenant's notes", async () => {
    const { data, error } = await tenantB.client.from("wine_notes").select("id").eq("wine_id", wineA!);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("cannot delete another tenant's note", async () => {
    await tenantB.client.from("wine_notes").delete().eq("id", noteA);
    // RLS filters the row out rather than erroring, so the proof is that it
    // survives — checked through tenant A, whose member can read it.
    const { data, error } = await tenantA.client.from("wine_notes").select("id").eq("id", noteA);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
  });

  it("cannot author a reference note that every other tenant would read as sourced fact", async () => {
    const { error } = await tenantB.client.from("wine_reference_notes").insert({
      canonical_wine_id: canonicalId,
      vintage: 2019,
      source_kind: "producer",
      source_name: "Invented Domaine",
      source_url: "https://example.invalid/not-a-real-sheet",
      fetched_at: new Date().toISOString(),
      body: "A tenant should not be able to publish this to everyone.",
    });
    // There is no INSERT policy on this table at all — the ingestion job is the
    // only writer.
    expect(error).not.toBeNull();
  });

  it("can read reference notes, which are global on purpose", async () => {
    const { data, error } = await tenantB.client
      .from("wine_reference_notes").select("id").eq("canonical_wine_id", canonicalId);
    expect(error).toBeNull();
    expect(data!.length).toBeGreaterThan(0);
  });
});
