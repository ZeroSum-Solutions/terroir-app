// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, test } from "vitest";

import type { Database } from "@/types/database";
import {
  createPilotFixture,
  type PilotActorName,
  type PilotFixture,
} from "./pilot";

let fixture: PilotFixture;
const runPilotLiveTests = process.env.RUN_PILOT_LIVE_TESTS === "1";

async function rows<T>(
  promise: PromiseLike<{ data: T[] | null; error: { code?: string } | null }>,
): Promise<T[]> {
  const { data, error } = await promise;
  expect(error).toBeNull();
  return data ?? [];
}

async function jwt(actor: PilotActorName): Promise<SupabaseClient<Database>> {
  const signedIn = await fixture.createJwtClient(actor);
  expect(signedIn.accessToken.split(".").length).toBe(3);
  return signedIn.client;
}

describe.skipIf(!runPilotLiveTests).sequential(
  "pilot real Auth JWT and PostgREST containment",
  () => {
  beforeAll(async () => {
    fixture = await createPilotFixture();
  }, 30_000);

  test("signed-out requests cannot read either catalog projection", async () => {
    const publishable = fixture.createAnonymousClient();
    const catalog = await publishable.from("pilot_v1_approved_catalog").select("*");
    const costs = await publishable
      .from("pilot_v1_approved_catalog_cost")
      .select("*");
    const packages = await publishable.from("pilot_packages").select("*");
    expect(catalog.error?.code).toBe("42501");
    expect(costs.error?.code).toBe("42501");
    expect(packages.error?.code).toBe("42501");
  });

  test("unfiltered A1, A2, and B1 reads are fixed to their JWT grant", async () => {
    const a1 = await jwt("a1");
    const a1Catalog = await rows(
      a1.from("pilot_v1_approved_catalog").select("*"),
    );
    expect(a1Catalog).toHaveLength(5);
    expect(new Set(a1Catalog.map((row) => row.venue_id))).toEqual(
      new Set([fixture.ids.venues.a1]),
    );
    expect(new Set(a1Catalog.map((row) => row.business_id))).toEqual(
      new Set([fixture.ids.businesses.a]),
    );
    expect(new Set(a1Catalog.map((row) => row.volume_ml))).toEqual(
      new Set([375, 750, 1500]),
    );
    expect(new Set(a1Catalog.map((row) => row.vintage_kind))).toEqual(
      new Set(["unknown", "non_vintage", "year"]),
    );
    expect(
      a1Catalog.find((row) => row.vintage_kind === "unknown")?.release_id,
    ).not.toBe(
      a1Catalog.find((row) => row.vintage_kind === "non_vintage")?.release_id,
    );
    expect(
      a1Catalog.some(
        (row) => row.package_id === fixture.ids.unapprovedPackage,
      ),
    ).toBe(false);
    expect(
      a1Catalog.some(
        (row) => row.approval_id === fixture.ids.withdrawnApproval,
      ),
    ).toBe(false);
    expect(JSON.stringify(a1Catalog)).not.toMatch(
      /cost_minor|cost_basis|currency/,
    );

    const a1Approvals = await rows(
      a1.from("pilot_catalog_approvals").select("*"),
    );
    const a1Packages = await rows(a1.from("pilot_packages").select("*"));
    expect(a1Approvals).toHaveLength(5);
    expect(a1Packages).toHaveLength(5);
    expect(
      a1Packages.some((row) => row.id === fixture.ids.unapprovedPackage),
    ).toBe(false);
    expect(
      a1Approvals.some((row) => row.id === fixture.ids.withdrawnApproval),
    ).toBe(false);
    expect(
      await rows(a1.from("pilot_v1_approved_catalog_cost").select("*")),
    ).toEqual([]);
    expect(await rows(a1.from("pilot_approval_costs").select("*"))).toEqual([]);
    const a1Write = await a1.from("pilot_groups").insert({
      name: `Forbidden JWT write ${fixture.runId}`,
    });
    expect(a1Write.error?.code).toBe("42501");

    const a1Cost = await jwt("a1Cost");
    expect(
      await rows(
        a1Cost
          .from("pilot_v1_approved_catalog_cost")
          .select("cost_minor,currency"),
      ),
    ).toEqual([{ cost_minor: 4250, currency: "USD" }]);
    expect(
      await rows(a1Cost.from("pilot_approval_costs").select("cost_minor,currency")),
    ).toEqual([{ cost_minor: 4250, currency: "USD" }]);

    const a2 = await jwt("a2");
    const a2Catalog = await rows(
      a2.from("pilot_v1_approved_catalog").select("*"),
    );
    expect(a2Catalog).toHaveLength(1);
    expect(a2Catalog[0]).toMatchObject({
      business_id: fixture.ids.businesses.a,
      venue_id: fixture.ids.venues.a2,
    });
    expect(
      await rows(a2.from("pilot_catalog_approvals").select("*")),
    ).toHaveLength(1);
    expect(await rows(a2.from("pilot_packages").select("*"))).toHaveLength(1);
    expect(
      await rows(a2.from("pilot_v1_approved_catalog_cost").select("*")),
    ).toEqual([]);
    expect(await rows(a2.from("pilot_approval_costs").select("*"))).toEqual([]);

    const b1 = await jwt("b1");
    const b1Catalog = await rows(
      b1.from("pilot_v1_approved_catalog").select("*"),
    );
    expect(b1Catalog).toHaveLength(1);
    expect(b1Catalog[0]).toMatchObject({
      business_id: fixture.ids.businesses.b,
      venue_id: fixture.ids.venues.b1,
    });
    expect(
      await rows(b1.from("pilot_catalog_approvals").select("*")),
    ).toHaveLength(1);
    expect(await rows(b1.from("pilot_packages").select("*"))).toHaveLength(1);
    expect(
      await rows(b1.from("pilot_v1_approved_catalog_cost").select("*")),
    ).toEqual([]);
    expect(await rows(b1.from("pilot_approval_costs").select("*"))).toEqual([]);
  });

  test("legacy-only and no-catalog users stay outside candidate authority", async () => {
    const legacyOnly = await jwt("legacyOnly");
    const legacyMemberships = await rows(
      legacyOnly.from("memberships").select("restaurant_id,role"),
    );
    expect(legacyMemberships).toHaveLength(1);
    expect(legacyMemberships[0].role).toBe("owner");
    for (const relation of [
      "pilot_groups",
      "pilot_businesses",
      "pilot_venues",
      "pilot_actor_grants",
      "pilot_producers",
      "pilot_wines",
      "pilot_releases",
      "pilot_packages",
      "pilot_catalog_approvals",
      "pilot_approval_costs",
    ] as const) {
      expect(await rows(legacyOnly.from(relation).select("*"))).toEqual([]);
    }
    expect(
      await rows(legacyOnly.from("pilot_v1_approved_catalog").select("*")),
    ).toEqual([]);
    expect(
      await rows(legacyOnly.from("pilot_v1_approved_catalog_cost").select("*")),
    ).toEqual([]);
    const write = await legacyOnly.from("pilot_venues").insert({
      business_id: fixture.ids.businesses.a,
      name: "Forbidden JWT write",
    });
    expect(write.error?.code).toBe("42501");

    const noCatalog = await jwt("noCatalog");
    expect(
      await rows(noCatalog.from("pilot_actor_grants").select("*")),
    ).toHaveLength(1);
    expect(
      await rows(noCatalog.from("pilot_v1_approved_catalog").select("*")),
    ).toEqual([]);
    expect(
      await rows(noCatalog.from("pilot_v1_approved_catalog_cost").select("*")),
    ).toEqual([]);
    expect(
      await rows(noCatalog.from("pilot_approval_costs").select("*")),
    ).toEqual([]);
    const escalation = await noCatalog
      .from("pilot_actor_grants")
      .update({ can_view_catalog: true, view_cost: true })
      .eq("user_id", fixture.actors.noCatalog.id);
    expect(escalation.error?.code).toBe("42501");
  });

  test("revocation takes effect for an already-issued JWT", async () => {
    const revoked = await jwt("revoked");
    expect(
      await rows(revoked.from("pilot_v1_approved_catalog").select("*")),
    ).toHaveLength(5);
    await fixture.revoke("revoked");
    expect(
      await rows(revoked.from("pilot_v1_approved_catalog").select("*")),
    ).toEqual([]);
    expect(await rows(revoked.from("pilot_packages").select("*"))).toEqual([]);
    const grants = await rows(
      revoked
        .from("pilot_actor_grants")
        .select("revoked_at,revoked_by"),
    );
    expect(grants).toHaveLength(1);
    expect(grants[0].revoked_at).not.toBeNull();
  });

  test("retains the run-owned Auth trigger side effects as evidence", () => {
    expect(fixture.retainedCounts).toEqual({
      users: 7,
      legacyMemberships: 7,
      legacyRestaurants: 7,
      legacyReasonCodes: 49,
    });
    console.log(
      JSON.stringify({
        event: "pilot-fixture-retained",
        runId: fixture.runId,
        actorIds: Object.fromEntries(
          Object.entries(fixture.actors).map(([name, actor]) => [
            name,
            actor.id,
          ]),
        ),
        businessIds: fixture.ids.businesses,
        venueIds: fixture.ids.venues,
        retainedCounts: fixture.retainedCounts,
      }),
    );
  });
  },
);
