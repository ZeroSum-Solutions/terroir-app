// @vitest-environment node
//
// Live checks for stock levels (migration 0183) through the real PostgREST, Auth and row-level security, with ordinary
// signed-in clients: two owners saving at the same moment, one request sent twice at once, what a save leaves alone,
// permissions split over two grants, a listing that ended, a deleted sign-in account, and the real down file.
//
// NEEDS 0182 for the last read of the deleted account: that migration disables the person when the account is deleted.
//
// KEPT ROWS: a saved level is history and no role can delete it. This run's synthetic restaurant therefore stays in the
// local stack, and down/0183 refuses there from then on. Prove a revert (`pnpm db:test:rollback`) before running this
// suite. The two split grants and the deleted sign-in account are put back at once, pass or fail; a worker killed
// between the two leaves them on this run's own synthetic people, and they are not in the undo journal.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`. Without live variables the suite is skipped, and a
// skip is not a pass.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { actorIdOf, ownerQuery, ownerSql, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import { addWines, createRestaurant, setTeamAccess } from "@/adapters/pilot/setup/onboarding";
import type { SaveStockLevelRequest } from "@/domains/pilot/stock-levels/contract";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";
import { readStockLevels, saveStockLevel, StockLevelRefusal } from "./stock-levels";

const ROUNDS = 5;
const DOWN = new URL("../../../../supabase/migrations/down/0183_pilot_stock_levels.down.sql", import.meta.url);
/** What a level must never change: the ledger, by count and content. The runner holds the stack, so nothing else writes. */
const LEDGER = ["stock_operations", "receipts", "receipt_lines", "receipt_money_components", "stock_lots", "stock_accounts", "stock_movements",
  "stock_postings", "stock_balances", "physical_bottles", "physical_stock_events"];
const ledger = () => ownerQuery(LEDGER.map((table) =>
  `select '${table}=' || count(*) || ':' || md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.${table} x`).join(" union all ") + " order by 1");

const refusal = async (work: Promise<unknown>) => work.then(() => "saved", (error: unknown) => {
  if (error instanceof StockLevelRefusal) return error.code;
  throw error;
});
/** Runs the real down file in a transaction that can never commit. */
const downAnswer = () => {
  try {
    ownerSql(`${readFileSync(DOWN, "utf8")}\ndo $$begin raise exception 'DOWN_NOT_REFUSED';end$$;`);
  } catch (error) { return String(error); }
  return "committed";
};

describe.skipIf(!runLive).sequential("stock levels against the live schema, RLS and Auth", () => {
  test("one of two saves is kept, a repeat is done once, and nobody without the right gets in", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      // The fixture keeps a run once it holds a delivery; levels alone are not on its list.
      const receiver = await signIn(seeded, "a1Cost");
      const receipt = await receiver.rpc("pilot_commit_receipt", {
        p_business_id: seeded.ids.businesses.a, p_venue_id: seeded.ids.venues.a1, p_operation_key: randomUUID(),
        p_command: { version: 1, kind: "receive", approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: "1", source_ref: "level run" },
      });
      expect(receipt.error).toBeNull();
      markCommitted();

      const owner = await signIn(seeded, "noGrant");
      const made = await createRestaurant(owner, { requestKey: randomUUID(), businessName: `Levels ${seeded.runId}`, venueName: "Dining room", places: [] });
      const scope = { businessId: made.businessId, venueId: made.venueId };
      const { wines: [wine] } = await addWines(owner, { requestKey: randomUUID(), ...scope, wines: [{ producer: `Levels ${seeded.runId}`, wine: "Village Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 }] });
      await setTeamAccess(owner, { businessId: scope.businessId, venueId: null, email: seeded.actors.a2.email, role: "owner" });
      await setTeamAccess(owner, { ...scope, email: seeded.actors.b1.email, role: "server" });
      const partner = await signIn(seeded, "a2"), server = await signIn(seeded, "b1");
      const request = (expectedVersion: number, minPackages: number | null): SaveStockLevelRequest =>
        ({ requestKey: randomUUID(), ...scope, packageId: wine.packageId, expectedVersion, minPackages });
      const stored = async () => (await readStockLevels(owner, scope, wine.packageId)).levels[0];
      const before = ledger();

      // Two owners from the same version, the first time from no level at all.
      for (let round = 0; round < ROUNDS; round += 1) {
        const numbers = [round * 10 + 1, round * 10 + 2];
        const answers = await Promise.all([refusal(saveStockLevel(owner, request(round, numbers[0]))), refusal(saveStockLevel(partner, request(round, numbers[1])))]);
        expect([...answers].sort(), `round ${round}`).toEqual(["STOCK_LEVEL_STALE", "saved"]);
        expect(await stored(), `round ${round}`).toMatchObject({ minPackages: numbers[answers.indexOf("saved")], levelVersion: round + 1 });
      }

      // The same request twice at once is one save, and its key is taken.
      const twice = request(ROUNDS, 99);
      const both = await Promise.all([saveStockLevel(owner, twice), saveStockLevel(owner, twice)]);
      expect(both.map((answer) => answer.replayed).sort()).toEqual([false, true]);
      expect(both.map((answer) => answer.levelVersion)).toEqual([ROUNDS + 1, ROUNDS + 1]);
      expect(await refusal(saveStockLevel(owner, { ...twice, minPackages: 98 }))).toBe("SETUP_KEY_CONFLICT");
      expect(downAnswer()).toContain("STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS");

      // Cleared: the number goes, the version and the history stay, and so does the refusal to go back.
      await saveStockLevel(owner, request(ROUNDS + 1, null));
      expect(await stored()).toMatchObject({ minPackages: null, levelVersion: ROUNDS + 2 });
      expect((await readStockLevels(owner, scope)).levels).toEqual([]);
      expect(downAnswer()).toContain("STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS");
      expect(ownerQuery(`select version || ':' || coalesce(min_packages_after::text, 'none') from public.pilot_stock_level_changes
        where venue_id = ${sqlLiteral(scope.venueId)}::uuid order by version`).slice(-2)).toEqual([`${ROUNDS + 1}:99`, `${ROUNDS + 2}:none`]);
      await saveStockLevel(owner, request(ROUNDS + 2, 6));
      const version = ROUNDS + 3;

      // Who may: a server reads and cannot save, a member of another business gets neither.
      expect(await readStockLevels(server, scope)).toMatchObject({ canEdit: false, levels: [{ minPackages: 6 }] });
      expect(await refusal(saveStockLevel(server, request(version, 7)))).toBe("STOCK_LEVEL_DENIED");
      expect(await refusal(readStockLevels(receiver, scope))).toBe("STOCK_LEVEL_DENIED");
      expect(await refusal(saveStockLevel(receiver, request(version, 7)))).toBe("STOCK_LEVEL_DENIED");
      expect((await owner.from("pilot_stock_level_changes" as never).select("version")).error?.code).toBe("42501");
      expect((await owner.from("pilot_stock_levels" as never).update({ min_packages: 1 } as never).eq("venue_id", scope.venueId)).error?.code).toBe("42501");

      // One grant with the catalog and one with the places are not one grant with both.
      const split = await signIn(seeded, "a1"), person = sqlLiteral(actorIdOf(seeded, "a1")), by = sqlLiteral(actorIdOf(seeded, "noGrant"));
      ownerSql(`insert into public.scope_grants(actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label, can_view_catalog, can_manage_places, granted_by_actor_id)
        values (${person}, ${sqlLiteral(scope.businessId)}, 'business', 'business_all', null, 'staff', true, false, ${by}),
          (${person}, ${sqlLiteral(scope.businessId)}, 'business', 'venue', ${sqlLiteral(scope.venueId)}, 'staff', false, true, ${by});`);
      try {
        expect(await readStockLevels(split, scope)).toMatchObject({ canEdit: false, levels: [{ minPackages: 6 }] });
        expect(await refusal(saveStockLevel(split, request(version, 7)))).toBe("STOCK_LEVEL_DENIED");
      } finally {
        ownerSql(`update public.scope_grants set revoked_at = now(), revoked_by_actor_id = ${by}
          where actor_id = ${person} and tenant_id = ${sqlLiteral(scope.businessId)} and revoked_at is null;`);
      }

      // A listing that ended yesterday hides the level and refuses a save; the level itself is kept.
      const account = sqlLiteral(seeded.actors.noGrant.id);
      const relist = (from: string, to: string) => ownerSql(`update public.pilot_catalog_approvals set withdrawn_at = now(), withdrawn_by = ${account}
          where venue_id = ${sqlLiteral(scope.venueId)} and package_id = ${sqlLiteral(wine.packageId)} and withdrawn_at is null;
        insert into public.pilot_catalog_approvals(id, package_id, business_id, venue_id, source_system, source_ref, approved_by, effective_from, effective_to)
          values (${sqlLiteral(randomUUID())}, ${sqlLiteral(wine.packageId)}, ${sqlLiteral(scope.businessId)}, ${sqlLiteral(scope.venueId)}, 'synthetic', 'Level run', ${account}, ${from}, ${to});`);
      relist("current_date - 9", "current_date - 1");
      expect((await readStockLevels(owner, scope)).levels).toEqual([]);
      expect((await readStockLevels(owner, scope, wine.packageId)).levels).toEqual([]);
      expect(await refusal(saveStockLevel(owner, request(version, 7)))).toBe("STOCK_LEVEL_NOT_LISTED");
      relist("current_date", "null");
      expect(await stored()).toMatchObject({ minPackages: 6, levelVersion: version });

      // A deleted sign-in account still holds a valid session for a while. It gets neither.
      const deleted = sqlLiteral(seeded.actors.a2.id);
      ownerSql(`update auth.users set deleted_at = now() where id = ${deleted};`);
      try {
        expect(["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED"]).toContain(await refusal(saveStockLevel(partner, request(version, 7))));
        expect(await refusal(readStockLevels(partner, scope))).toBe("STOCK_LEVEL_DENIED");
      } finally {
        ownerSql(`update auth.users set deleted_at = null where id = ${deleted};
          update public.actors set disabled_at = null where auth_user_id = ${deleted} and disabled_at is not null;`);
      }

      expect(await stored()).toMatchObject({ minPackages: 6, levelVersion: version });
      expect(ledger()).toEqual(before);
    });
  }, 120_000);
});
