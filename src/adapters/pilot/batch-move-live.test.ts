// @vitest-environment node
//
// Live checks for the batch set-up and batch move commands (migration 0178) through the real PostgREST, Auth and
// row-level security, with ordinary signed-in clients and the shipped adapters only.
// supabase/tests/0178_batch_setup_and_move.sql covers every refusal and the corruption checks; this file proves the
// wire: exact receipts, the 409 review code, replay, two people at once, the largest batch, and another account.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header).
// With no live variables the suite is skipped, and a skip is not a pass.
//
// CLEANUP: stock history is immutable, so the fixture's rows stay in the local stack under this run's own ids once a
// receipt commits. Raised permissions on this run's own grants go back to their earlier values through the journal.
// ORDER: the 0178 down file refuses while those rows exist. Run db:test:rollback, and finish any change to 0178, first
// (docs/runbooks/local-migrate.md, "A migration that is not on main yet").
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { actorIdOf, ownerQuery, raiseGrantFlags, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { batchRequestSchema, type BatchRequest } from "@/domains/custody/batch-move";
import { createServiceCommand } from "@/domains/custody/physical-command";
import { venuePlaceRequestSchema } from "@/domains/custody/venue-place-contract";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { commitBatch } from "./batch-move";
import { readBottleHistory } from "./bottle-history";
import { commitPhysicalRequest } from "./physical-ledger";
import { commitVenuePlace } from "./venue-places";

describe.skipIf(!runLive).sequential("batch set-up and move against the live schema, RLS and Auth", () => {
  test("a counter sets up three deliveries, moves bottles together, and cannot pour", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues;
      const session = await signIn(seeded, "a1Cost"), client = session as unknown as ReceivingDb;
      const actorUserId = seeded.actors.a1Cost.id;
      const scope = { actorId: actorIdOf(seeded, "a1Cost"), tenantId: business.toLowerCase(), venueId: a1.toLowerCase() };
      const packageId = seeded.ids.catalog.packageId.toLowerCase();

      const lotIds: string[] = [];
      for (const count of ["60", "50", "4"]) {
        const receipt = await session.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1, p_operation_key: randomUUID(),
          p_command: { version: 1, kind: "receive", source_ref: "batch move live", approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: count } });
        expect(receipt.error).toBeNull();
        markCommitted();
        lotIds.push(...ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
          join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral((receipt.data as { receipt_id: string }).receipt_id)}`));
      }
      const request = (action: BatchRequest["action"], command: object) => batchRequestSchema.parse({ version: 1, actorUserId, scope, operationKey: randomUUID(), action, command });
      const setup = request("setup", { version: 1, lotIds: [...lotIds].sort() });
      await expect(commitBatch(client, setup)).rejects.toThrow("batch_denied");
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_count"]);
      const made = await commitBatch(client, setup);
      expect(made).toMatchObject({ createdBottles: 114, replayed: false });
      expect(await commitBatch(client, setup)).toEqual({ ...made, replayed: true });

      const at = (placeId: string) => Number(ownerQuery(`select count(*) from public.physical_bottles where owner_tenant_id = ${sqlLiteral(business)}
        and custody_location_id = ${sqlLiteral(placeId)} and status = 'sealed' and not retired`)[0]);
      const total = () => ownerQuery(`select coalesce(sum(b.quantity), 0) from public.stock_balances b join public.stock_accounts a on a.id = b.account_id
        where b.owner_tenant_id = ${sqlLiteral(business)} and a.kind = 'available_sealed'`)[0];
      const stockBefore = total();
      const [home] = ownerQuery(`select distinct custody_location_id from public.physical_bottles where lot_id = ${sqlLiteral(lotIds[0])}`);
      const bin = randomUUID();
      const move = (from: string, to: string, quantity: number, expectedSourceCount: number) => request("move",
        { version: 1, kind: "batch_move", packageId, sourcePlaceId: from, destinationPlaceId: to, quantity, expectedSourceCount, confirmsBottlesPresent: true });
      await expect(commitBatch(client, move(home, bin, 12, 114))).rejects.toThrow("batch_denied");

      raiseGrantFlags(seeded, "a1Cost", a1, ["can_manage_places", "can_place_sealed"]);
      raiseGrantFlags(seeded, "a1", a1, ["can_place_sealed"]);
      await commitVenuePlace(client, venuePlaceRequestSchema.parse({ actorUserId, scope, operationKey: randomUUID(),
        command: { version: 1, kind: "create", placeId: bin, parentId: home, placeKind: "bin", name: "Batch live bin" } }));

      // Two people move from the same count at once: one move is recorded, the other is asked to look again.
      const colleague = await signIn(seeded, "a1") as unknown as ReceivingDb;
      const theirs = move(home, bin, 12, 114);
      const race = [{ client, request: move(home, bin, 12, 114) },
        { client: colleague, request: batchRequestSchema.parse({ ...theirs, actorUserId: seeded.actors.a1.id, scope: { ...scope, actorId: actorIdOf(seeded, "a1") } }) }];
      expect(race[1].request.scope.actorId).not.toBe(race[0].request.scope.actorId);
      const answers = await Promise.allSettled(race.map((item) => commitBatch(item.client, item.request)));
      expect(answers.map((answer) => answer.status).sort()).toEqual(["fulfilled", "rejected"]);
      // Both take their own grant first and then wait for the business row, so the loser always gets to see the new count.
      // A deadlock (40P01), a busy place lock (40001) or a lost connection would come back as batch_uncertain and fail here.
      const lost = answers.findIndex((answer) => answer.status === "rejected"), loser = race[lost], winner = race[1 - lost];
      expect((answers[lost] as PromiseRejectedResult).reason).toMatchObject({ name: "BatchCommandError", code: "batch_review_required" });
      await expect(commitBatch(loser.client, loser.request)).rejects.toThrow("batch_review_required");
      expect([at(home), at(bin)]).toEqual([102, 12]);
      const first = await commitBatch(winner.client, winner.request);
      expect(first).toMatchObject({ replayed: true, movedCount: 12 });
      expect([at(home), at(bin)]).toEqual([102, 12]);

      // The largest batch fits in one request.
      const started = Date.now();
      expect(await commitBatch(client, move(home, bin, 100, 102))).toMatchObject({ movedCount: 100, replayed: false });
      console.info(`100 bottles moved in ${Date.now() - started} ms`);
      expect([at(home), at(bin)]).toEqual([2, 112]);
      expect(total()).toBe(stockBefore);

      if (first.kind !== "venue_sealed_batch_move") throw new Error("kind");
      const history = await readBottleHistory(client, actorUserId, scope, first.moved[0].bottleId);
      expect(history.events.map((event) => event.kind)).toEqual(["move"]);
      // Counting and placing never include pouring.
      const open = createServiceCommand(history.bottle, scope, { operationKey: randomUUID(), kind: "open", preservationMethod: "none" });
      await expect(commitPhysicalRequest(client, { version: 1, actorUserId, scope, operationKey: open.operationKey, action: "service", command: open })).rejects.toThrow("PHYSICAL_PERMISSION_DENIED");

      const outsider = await signIn(seeded, "noGrant") as unknown as ReceivingDb;
      await expect(commitBatch(outsider, move(bin, home, 1, 112))).rejects.toThrow("batch_denied");
      await expect(commitBatch(outsider, setup)).rejects.toThrow("batch_denied");
    });
  }, 180_000);
});
