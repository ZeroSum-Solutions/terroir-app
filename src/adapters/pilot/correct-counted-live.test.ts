// @vitest-environment node
//
// Live check for migration 0197 through the real PostgREST, Auth and row-level security, with ordinary signed-in clients.
// One person corrects a counted delivery while another sends a new count of it. supabase/tests/0197_correct_counted_delivery.sql
// proves each correction in one rolled-back transaction; only two connections can show that the two commands take turns. Both are
// held at the venue row by a third connection, in either order, and must end in one of two serial orders:
//  - the count first: it is recorded, and the replacement carries the new number;
//  - the correction first: the replacement carries the earlier number, and the count is refused and changes nothing.
// A correction sent twice under one key is recorded once.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header). With no live variables
// the suite is skipped, and a skip is not a pass.
// CLEANUP: stock history is immutable, so the fixture's rows stay once the first receipt commits. The raised grant flags are
// journaled and restored. The hold writes nothing.
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vitest";

import {
  actorIdOf, holdVenueRow, ownerQuery, raiseGrantFlags, runLive, signIn, venueHoldIsOn, withLedgerFixture,
} from "@/adapters/agents/context/live.test-helper";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { readReceiptCorrections } from "./receipt-corrections";
import { readLiveReconciliationWindow } from "./reconciliation";
import { readHistoricalLots } from "./reconciliation/live-window-read-pages";

const ROUNDS = 4;
const HOLD_SECONDS = 3;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
type Begun = { sessionId: string; lots: { lotId: string; custodyLocationId: string; packageCount: number; postingVersion: number }[] };

describe.skipIf(!runLive).sequential("a counted delivery corrected while it is counted again, live", () => {
  test("the count and the correction end in one serial order, and the note stays readable", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues, { catalog } = seeded.ids;
      const scope = { businessId: business.toLowerCase(), venueId: a1.toLowerCase() };
      const [counter, writer] = await Promise.all((["a1", "a1Cost"] as const).map(name => signIn(seeded, name)));
      raiseGrantFlags(seeded, "a1", a1, ["can_service", "can_count"]);
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service", "can_count"]);
      const receipt = (key: string, command: object) => writer.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1, p_operation_key: key, p_command: { version: 1, source_ref: "correct counted live", ...command } });
      const wine = (count: number) => ({ approval_id: catalog.approvalId, package_id: catalog.packageId, package_count: String(count) });
      const lotOf = (receiptId: string) => ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral(receiptId)}`)[0];
      const stock = (lotId: string) => Number(ownerQuery(`select coalesce(sum(b.quantity), 0) from public.stock_balances b join public.stock_accounts a on a.id = b.account_id
        where a.kind = 'available_sealed' and b.lot_id = ${sqlLiteral(lotId)}`)[0]);
      const placeOf = (lotId: string) => ownerQuery(`select a.custody_location_id from public.stock_balances b join public.stock_accounts a on a.id = b.account_id
        where a.kind = 'available_sealed' and b.lot_id = ${sqlLiteral(lotId)}`)[0];
      // A count begun now; the returned function sends it.
      const count = async (client: SupabaseClient, lotId: string, target: number) => {
        const ids = { p_tenant_id: business, p_venue_id: a1 }, operationKey = randomUUID();
        const begun = await client.rpc("pilot_begin_count", { ...ids, p_operation_key: randomUUID(), p_command: { version: 2, bottleIds: [], lotLocations: [{ lotId, custodyLocationId: placeOf(lotId) }] } });
        expect(begun.error).toBeNull();
        const { sessionId, lots } = begun.data as Begun;
        return () => Promise.resolve(client.rpc("pilot_commit_count", { ...ids, p_operation_key: operationKey, p_command: { version: 2, operationKey, actorId: actorIdOf(seeded, "a1"), tenantId: scope.businessId, venueId: scope.venueId,
          kind: "physical_count", sessionId, entries: [], sealedEntries: lots.map(lot => ({ lotId, custodyLocationId: lot.custodyLocationId, expectedPostingVersion: lot.postingVersion,
            expectedPackages: lot.packageCount, targetPackages: target, note: null })) } }));
      };

      const winners: string[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        const received = await receipt(randomUUID(), { kind: "receive", ...wine(8) });
        expect(received.error).toBeNull();
        markCommitted();
        const receiptId = (received.data as { receipt_id: string }).receipt_id, lotId = lotOf(receiptId);
        // Bottles are set up before a count, as the count screen needs.
        expect((await writer.rpc("pilot_materialize_bottles", { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 1, lotId } })).error).toBeNull();
        expect((await (await count(counter, lotId, 6))()).error).toBeNull();

        const again = await count(counter, lotId, 5), key = randomUUID(), reason = `Typed eight, six came (${round})`;
        const correct = () => Promise.resolve(receipt(key, { kind: "replace", receipt_id: receiptId, reason, cost: null, ...wine(7) }));
        const tag = `hold_${randomUUID().replaceAll("-", "")}`, started = Date.now(), held = holdVenueRow(a1, HOLD_SECONDS, tag);
        held.catch(() => undefined);
        for (let waitedMs = 0; !venueHoldIsOn(tag); waitedMs += 150) {
          if (waitedMs > 20_000) throw new Error("the hold never took the venue row");
          await pause(150);
        }
        // Whichever is sent first queues first; the correction is also sent a second time under its key.
        const counting = round % 2 ? again() : pause(500).then(again), correcting = round % 2 ? pause(500).then(correct) : correct();
        const [counted, corrected, repeated] = await Promise.all([counting, correcting, pause(1000).then(correct)]);
        expect(Date.now(), "all three waited for the venue row").toBeGreaterThanOrEqual(started + HOLD_SECONDS * 1000);
        await held;
        expect(corrected.error).toBeNull();
        expect(repeated.error).toBeNull();
        // A count that lost says why. Any other failure is a fault, not a lost race.
        if (counted.error) expect(counted.error.message).toMatch(/^PHYSICAL_COUNT_(STALE_CUTOFF|DELIVERY_REVERSED)$/);
        const replacedBy = (corrected.data as { receipt_id: string }).receipt_id, carried = counted.error ? 6 : 5;
        expect((repeated.data as { receipt_id: string }).receipt_id).toBe(replacedBy);
        expect([stock(lotId), stock(lotOf(replacedBy))]).toEqual([0, carried]);
        winners.push(counted.error ? "correction" : "count");

        // Someone who may not correct reads the note too, with the count that stood when it was corrected. No e-mail: not an owner.
        const told = await readReceiptCorrections(counter as unknown as ReceivingDb, scope, [{ receiptId, reversed: true, correctsReceiptId: null }, { receiptId: replacedBy, reversed: false, correctsReceiptId: receiptId }]);
        expect(told.corrections).toMatchObject([{ receiptId, reason, self: false, email: null, replacedBy, countedPackages: carried, countKept: true }]);
        expect(told.carried).toEqual([{ receiptId: replacedBy, countedPackages: carried }]);
      }
      // The variance report reads the same deliveries with the reader's own rights, each at the place its stock was posted to.
      const reader = writer as unknown as ReceivingDb, custody = { actorId: actorIdOf(seeded, "a1Cost"), tenantId: scope.businessId, venueId: scope.venueId };
      const lots = await readHistoricalLots(reader, custody);
      expect(lots).toHaveLength(ROUNDS * 2);
      for (const lot of lots) expect(lot.disposition.line.receipt.destination_location_id).toBe(placeOf(lot.id));
      // Every wine here was counted, so the report answers for it, whatever it can compare.
      expect((await readLiveReconciliationWindow(reader, custody)).packages).toHaveLength(1);
      // Both orders were really tried: the one sent first queues first.
      expect(new Set(winners)).toEqual(new Set(["count", "correction"]));
      console.log(`race winners: ${winners.join(" ")}`);
    });
  }, 300_000);
});
