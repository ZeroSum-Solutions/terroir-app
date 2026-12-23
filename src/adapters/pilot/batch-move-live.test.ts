// @vitest-environment node
//
// Live check that the batch set-up and batch move commands are closed (migration 0184), through the real PostgREST and
// Auth, with ordinary signed-in clients and the shipped adapters only. The agent viewer's own refusal is in
// agent/agent-viewer-live.test.ts; exact owner and manager access is in supabase/tests/0184_close_batch_stock_commands.sql.
//
// NOT COVERED LIVE while the commands are closed: exact receipts, replay, the 409 review code, two people moving from one
// count at once, and a 100-bottle batch. supabase/tests/0178_batch_setup_and_move.sql covers the first three, but not two
// people at once and not a batch of 100. The migration that opens the commands again must bring those live checks back:
// they are in this file's history, in the version that came with migration 0178.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header).
// With no live variables the suite is skipped, and a skip is not a pass.
//
// CLEANUP: stock history is immutable, so the fixture's rows stay in the local stack under this run's own ids once a
// receipt commits. Raised permissions on this run's own grants go back to their earlier values through the journal.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { actorIdOf, ownerQuery, raiseGrantFlags, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { batchRequestSchema, type BatchRequest } from "@/domains/custody/batch-move";
import { venuePlaceRequestSchema } from "@/domains/custody/venue-place-contract";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { commitBatch } from "./batch-move";
import { commitPhysicalRequest } from "./physical-ledger";
import { commitVenuePlace } from "./venue-places";

const CLOSED = { setup: "pilot_materialize_bottles_batch", move: "pilot_commit_batch_move" } as const;

describe.skipIf(!runLive).sequential("batch set-up and move are closed on the live schema and Auth", () => {
  test("two people with every stock permission and a signed-out caller are refused, and the single commands still work", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues;
      const packageId = seeded.ids.catalog.packageId.toLowerCase();
      const signedIn = async (name: "a1Cost" | "a1") => {
        const session = await signIn(seeded, name);
        raiseGrantFlags(seeded, name, a1, ["can_service", "can_count", "can_manage_places", "can_place_sealed"]);
        return { session, client: session as unknown as ReceivingDb, actorUserId: seeded.actors[name].id,
          scope: { actorId: actorIdOf(seeded, name), tenantId: business.toLowerCase(), venueId: a1.toLowerCase() } };
      };
      // Neither has the exact access of an owner or a manager. Each holds one grant for this venue, raised to every
      // permission the batch commands ask for. a1Cost can also see and enter costs, and a1 cannot.
      const costPerson = await signedIn("a1Cost"), stockPerson = await signedIn("a1");

      const lotIds: string[] = [];
      for (const count of ["3", "2"]) {
        const receipt = await costPerson.session.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1, p_operation_key: randomUUID(),
          p_command: { version: 1, kind: "receive", source_ref: "closed batch live", approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: count } });
        expect(receipt.error).toBeNull();
        markCommitted();
        lotIds.push(...ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
          join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral((receipt.data as { receipt_id: string }).receipt_id)}`));
      }
      expect(lotIds).toHaveLength(2);

      // The single commands: one delivery is set up, a bin is made and one bottle moves there.
      await commitPhysicalRequest(costPerson.client, { version: 1, actorUserId: costPerson.actorUserId, scope: costPerson.scope, operationKey: randomUUID(),
        action: "materialize", command: { version: 1, lotId: lotIds[0] } });
      const [home] = ownerQuery(`select distinct custody_location_id from public.physical_bottles where lot_id = ${sqlLiteral(lotIds[0])}`);
      const bin = randomUUID();
      await commitVenuePlace(stockPerson.client, venuePlaceRequestSchema.parse({ actorUserId: stockPerson.actorUserId, scope: stockPerson.scope, operationKey: randomUUID(),
        command: { version: 1, kind: "create", placeId: bin, parentId: home, placeKind: "bin", name: "Closed batch bin" } }));
      const bottleOf = (id: string) => stockPerson.session.from("pilot_stock_bottles")
        .select("bottle_id,lot_id,wine_id,captured_capacity_ml,remaining_ml,state_version,custody_location_id").eq("bottle_id", id).single();
      const [bottleId] = ownerQuery(`select id from public.physical_bottles where lot_id = ${sqlLiteral(lotIds[0])} order by lot_ordinal limit 1`);
      const { data: bottle, error: unread } = await bottleOf(bottleId);
      expect(unread).toBeNull();
      await commitVenuePlace(stockPerson.client, venuePlaceRequestSchema.parse({ actorUserId: stockPerson.actorUserId, scope: stockPerson.scope, operationKey: randomUUID(),
        command: { version: 1, kind: "move", bottleId, lotId: bottle?.lot_id, packageId, wineId: bottle?.wine_id, capturedCapacityMl: bottle?.captured_capacity_ml,
          expectedVersion: bottle?.state_version, expectedRemainingMl: bottle?.remaining_ml, expectedStatus: "sealed", expectedRetired: false,
          sourcePlaceId: home, destinationPlaceId: bin, reason: "Closed batch single move", confirmsSameBottlePresent: true } }));
      expect((await bottleOf(bottleId)).data?.custody_location_id).toBe(bin);

      const stock = () => ownerQuery(["stock_operations", "stock_movements", "stock_postings", "stock_balances", "physical_bottles", "physical_stock_events"]
        .map((table) => `select '${table} ' || count(*) || ' ' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '-')
          from public.${table} t where t.owner_tenant_id = ${sqlLiteral(business)}`).join(" union all "));
      const before = stock();
      const commands: Record<BatchRequest["action"], object> = {
        setup: { version: 1, lotIds: [lotIds[1]] },
        move: { version: 1, kind: "batch_move", packageId, sourcePlaceId: home, destinationPlaceId: bin, quantity: 2, expectedSourceCount: 2, confirmsBottlesPresent: true },
      };
      const signedOut = seeded.createAnonymousClient();
      for (const action of ["setup", "move"] as const) {
        const refused = await signedOut.rpc(CLOSED[action], { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: commands[action] });
        expect(refused.data).toBeNull();
        expect(refused.error).toMatchObject({ code: "42501", message: `permission denied for function ${CLOSED[action]}` });
      }
      for (const person of [costPerson, stockPerson]) {
        for (const action of ["setup", "move"] as const) {
          const request = batchRequestSchema.parse({ version: 1, actorUserId: person.actorUserId, scope: person.scope, operationKey: randomUUID(), action, command: commands[action] });
          const refused = await person.session.rpc(CLOSED[action], { p_tenant_id: request.scope.tenantId, p_venue_id: request.scope.venueId,
            p_operation_key: request.operationKey, p_command: request.command });
          expect(refused.data ?? null).toBeNull();
          // The commands' own refusals carry the same code, so the text is what shows the command never started.
          expect(refused.error).toMatchObject({ code: "42501", message: `permission denied for function ${CLOSED[action]}` });
          await expect(commitBatch(person.client, request)).rejects.toMatchObject({ name: "BatchCommandError", code: "batch_denied" });
        }
      }
      expect(stock()).toEqual(before);
    });
  }, 60_000);
});
