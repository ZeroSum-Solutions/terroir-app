// @vitest-environment node
//
// Live checks for selling prices (migrations 0181 and 0184) through the real PostgREST, Auth and row-level security, with
// ordinary signed-in clients: two owners saving a price for one wine at the same moment, what a server may read, and
// the venue currency (0179) held by a recorded price.
//
// KEPT ROWS: a saved price is history and no role can delete it. This run's synthetic restaurant therefore stays in the
// local stack, and down/0181 and down/0184 refuse there from then on. Prove a revert before running this suite.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`. Without live variables the suite is skipped, and a
// skip is not a pass.
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { ownerQuery, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import { ListRefusal } from "@/adapters/pilot/list/rpc";
import { addWines, createRestaurant, setTeamAccess } from "@/adapters/pilot/setup/onboarding";
import { saveVenueSettings, VenueSettingsRefusal } from "@/adapters/pilot/venue-settings/venue-settings";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";
import { readWinePrices, setWinePrices } from "./prices";

const ROUNDS = 5;

describe.skipIf(!runLive).sequential("selling prices against the live schema, RLS and Auth", () => {
  test("of two owners saving at once one price is kept and the other is told, and nobody loses a price", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      // The fixture keeps a run once it holds a delivery; prices alone are not on its list.
      const receiver = await signIn(seeded, "a1Cost");
      const receipt = await receiver.rpc("pilot_commit_receipt", {
        p_business_id: seeded.ids.businesses.a, p_venue_id: seeded.ids.venues.a1, p_operation_key: randomUUID(),
        p_command: { version: 1, kind: "receive", approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: "1", source_ref: "price run" },
      });
      expect(receipt.error).toBeNull();
      markCommitted();

      const owner = await signIn(seeded, "noGrant");
      const made = await createRestaurant(owner, { requestKey: randomUUID(), businessName: `Prices ${seeded.runId}`, venueName: "Dining room", places: [] });
      const scope = { businessId: made.businessId, venueId: made.venueId };
      const { wines: [wine] } = await addWines(owner, { requestKey: randomUUID(), ...scope, wines: [{ producer: `Prices ${seeded.runId}`, wine: "Village Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 }] });
      await setTeamAccess(owner, { businessId: scope.businessId, venueId: null, email: seeded.actors.a2.email, role: "owner" });
      await setTeamAccess(owner, { ...scope, email: seeded.actors.b1.email, role: "server" });
      const partner = await signIn(seeded, "a2"), server = await signIn(seeded, "b1");
      const save = (client: typeof owner, amountMinor: string, expectedPriceId: string | null) => setWinePrices(client, {
        requestKey: randomUUID(), accountId: seeded.actors.noGrant.id, ...scope, currency: "EUR", timeZone: null,
        lines: [{ approvalId: wine.approvalId, serving: "bottle", pourMl: null, expectedPriceId, expectedCurrentPriceId: expectedPriceId, amountMinor, taxBasis: "before_tax", startsAt: null }],
      });
      const refusal = async (work: Promise<unknown>) => work.then(() => "saved", (error: unknown) => {
        if (error instanceof ListRefusal || error instanceof VenueSettingsRefusal) return error.code;
        throw error;
      });

      expect(await refusal(save(owner, "4000", null))).toBe("LIST_CURRENCY_NOT_SET");
      const settings = { timeZone: "Europe/Paris", dayStartHour: 5, currency: "EUR" as const };
      await saveVenueSettings(owner, { requestKey: randomUUID(), ...scope, expectedVersion: 0, settings });
      // The first price and a change of currency sent together, before any price holds the currency: one of the two is
      // refused, and never is a price in a currency the venue has left. Nothing here forces the two to overlap.
      const [currencyChange, firstPrice] = await Promise.all([
        refusal(saveVenueSettings(owner, { requestKey: randomUUID(), ...scope, expectedVersion: 1, settings: { ...settings, currency: "USD" } })),
        refusal(save(partner, "4000", null)),
      ]);
      expect([["saved", "LIST_CURRENCY_CHANGED"], ["VENUE_CURRENCY_IN_USE", "saved"]]).toContainEqual([currencyChange, firstPrice]);
      let version = 1;
      if (currencyChange === "saved") {
        await saveVenueSettings(owner, { requestKey: randomUUID(), ...scope, expectedVersion: 2, settings });
        version = 3;
        expect(await refusal(save(partner, "4000", null))).toBe("saved");
      }

      let newest = (await readWinePrices(owner, scope, [wine.packageId])).prices[0].newestPriceId;
      for (let round = 0; round < ROUNDS; round += 1) {
        const amounts = [String(4000 + round * 10 + 1), String(4000 + round * 10 + 2)];
        const answers = await Promise.all([refusal(save(owner, amounts[0], newest)), refusal(save(partner, amounts[1], newest))]);
        expect([...answers].sort(), `round ${round}`).toEqual(["LIST_PRICE_STALE", "saved"]);
        const { prices: [series] } = await readWinePrices(owner, scope, [wine.packageId]);
        expect(series.current?.amountMinor, `round ${round}`).toBe(amounts[answers.indexOf("saved")]);
        expect(series.newestPriceId).not.toBe(newest);
        newest = series.newestPriceId;
      }
      expect(ownerQuery(`select ordinal || ':' || (previous_price_id is not null) from public.pilot_wine_prices where owner_tenant_id = ${sqlLiteral(scope.businessId)}::uuid order by ordinal`))
        .toEqual(["1:false", "2:true", "3:true", "4:true", "5:true", "6:true"]);

      const seen = await readWinePrices(server, scope, [wine.packageId]);
      expect(seen).toMatchObject({ canEdit: false, currency: "EUR", timeZone: "Europe/Paris" });
      expect(seen.prices).toHaveLength(1);
      expect(seen.prices[0]).toMatchObject({ newestPriceId: null, next: null });
      expect(await refusal(save(server, "9900", newest))).toBe("SETUP_NOT_OWNER");
      expect(await refusal(readWinePrices(receiver, scope, [wine.packageId]))).toBe("LIST_DENIED");
      expect((await owner.from("pilot_wine_prices" as never).select("id")).error?.code).toBe("42501");
      expect(await refusal(saveVenueSettings(owner, { requestKey: randomUUID(), ...scope, expectedVersion: version, settings: { ...settings, currency: "USD" } }))).toBe("VENUE_CURRENCY_IN_USE");
    });
  }, 120_000);
});
