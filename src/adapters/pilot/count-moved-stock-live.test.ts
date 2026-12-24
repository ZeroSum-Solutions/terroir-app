// @vitest-environment node
//
// Live checks for migration 0191 through the real PostgREST, Auth and row-level security, with ordinary signed-in
// clients: a sealed count and another writer of the same package at the same place, sent together over two connections.
// The check reads posting versions under the venue lock that begin, delivery, service and count commands all take, so the
// two never interleave. supabase/tests/0191_count_moved_stock.sql proves each refusal in one rolled-back transaction;
// only a run with two connections can show that the lock holds.
//
// What each interleaving may end in (a delivery or an opened bottle is recorded in both; only the count differs):
//  - the writer first: the count is refused with PHYSICAL_COUNT_STOCK_MOVED and changes nothing, and a new count works;
//  - the count first: both are recorded.
// Two counts of neighbouring deliveries, each posting a change, are the case that cannot end in both: whoever is second
// is refused, so the winner's number is never added on top of the other's.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header). With no live
// variables the suite is skipped, and a skip is not a pass.
// CLEANUP: stock history is immutable, so the fixture's rows stay once the first receipt commits. The raised grant flags
// are journaled and restored.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { actorIdOf, ownerQuery, raiseGrantFlags, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

const ROUNDS = 6;
const MOVED = "PHYSICAL_COUNT_STOCK_MOVED";

type Lot = { lotId: string; custodyLocationId: string; packageCount: number; postingVersion: string };
type Begun = { sessionId: string; lots: Lot[] };
type Answer = { error: { message: string } | null; data: unknown };

describe.skipIf(!runLive).sequential("a sealed count against other writers of the same package, live", () => {
  test("a delivery, an opened bottle of a neighbouring delivery and a neighbouring count each end in one serial order", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues, { catalog } = seeded.ids;
      const counter = await signIn(seeded, "a1Cost"), writer = await signIn(seeded, "a1Cost");
      const scope = { actorId: actorIdOf(seeded, "a1Cost"), tenantId: business.toLowerCase(), venueId: a1.toLowerCase() };
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service", "can_count"]);

      const receive = (client: typeof counter, packages: number) => client.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1,
        p_operation_key: randomUUID(), p_command: { version: 1, kind: "receive", source_ref: "count moved stock live", approval_id: catalog.approvalId,
          package_id: catalog.packageId, package_count: String(packages) } });
      const lotOf = (receiptId: string) => ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral(receiptId)}`)[0];
      // A delivery of the shared package with its bottles set up, as the set-up screen does.
      const deliver = async (packages: number) => {
        const received = await receive(counter, packages);
        expect(received.error).toBeNull();
        markCommitted();
        const lotId = lotOf((received.data as { receipt_id: string }).receipt_id);
        const made = await counter.rpc("pilot_materialize_bottles", { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 1, lotId } });
        expect(made.error).toBeNull();
        return lotId;
      };
      const stock = (lotId: string) => Number(ownerQuery(`select coalesce(sum(b.quantity), 0) from public.stock_balances b join public.stock_accounts a on a.id = b.account_id
        where a.kind = 'available_sealed' and b.lot_id = ${sqlLiteral(lotId)}`)[0]);
      const sealedBottle = (lotId: string) => {
        const [row] = ownerQuery(`select concat_ws('|', id, wine_id, captured_capacity_ml, state_version, remaining_ml) from public.physical_bottles
          where lot_id = ${sqlLiteral(lotId)} and status = 'sealed' and not retired order by id limit 1`);
        const [bottleId, wineId, capturedCapacityMl, expectedVersion, expectedRemainingMl] = row.split("|");
        return { bottleId, wineId, capturedCapacityMl: Number(capturedCapacityMl), expectedVersion: Number(expectedVersion), expectedRemainingMl: Number(expectedRemainingMl) };
      };

      // A count session over some deliveries at their place, and the sealed count it sends later.
      const begin = async (lotIds: string[]) => {
        const lotLocations = lotIds.map(lotId => ({ lotId, custodyLocationId: ownerQuery(`select custody_location_id from public.physical_bottles
          where lot_id = ${sqlLiteral(lotId)} and not retired limit 1`)[0] }));
        const begun = await counter.rpc("pilot_begin_count", { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(),
          p_command: { version: 2, bottleIds: [], lotLocations } });
        expect(begun.error).toBeNull();
        return begun.data as Begun;
      };
      const commit = (begun: Begun, targets: Record<string, number>) => {
        const operationKey = randomUUID();
        return () => writer.rpc("pilot_commit_count", { p_tenant_id: business, p_venue_id: a1, p_operation_key: operationKey,
          p_command: { version: 2, operationKey, ...scope, kind: "physical_count", sessionId: begun.sessionId, entries: [],
            sealedEntries: begun.lots.map(lot => ({ lotId: lot.lotId, custodyLocationId: lot.custodyLocationId, expectedPostingVersion: lot.postingVersion,
              expectedPackages: lot.packageCount, targetPackages: targets[lot.lotId], note: null })) } }) as unknown as Promise<Answer>;
      };
      const open = (lotId: string) => {
        const bottle = sealedBottle(lotId), operationKey = randomUUID();
        return () => counter.rpc("pilot_commit_physical_service", { p_tenant_id: business, p_venue_id: a1, p_operation_key: operationKey,
          p_command: { version: 1, operationKey, ...scope, bottleId: bottle.bottleId, lotId, wineId: bottle.wineId, capturedCapacityMl: bottle.capturedCapacityMl,
            expectedVersion: bottle.expectedVersion, expectedRemainingMl: bottle.expectedRemainingMl, expectedStatus: "sealed", kind: "open", preservationMethod: "none" } }) as unknown as Promise<Answer>;
      };
      // Both sent at the same moment, in an order that changes with the round; answers come back in the order named.
      const together = async <T extends Answer>(round: number, first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> => {
        if (round % 2 === 0) { const [a, b] = await Promise.all([first(), second()]); return [a, b]; }
        const [b, a] = await Promise.all([second(), first()]);
        return [a, b];
      };
      // A count the person sends again after a refusal, from a new session, goes through.
      const again = async (lotId: string, target: number) => {
        const fresh = await begin([lotId]);
        expect((await commit(fresh, { [lotId]: target })()).error).toBeNull();
        expect(stock(lotId)).toBe(target);
      };

      const winners: string[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        // (a) A count against a delivery of the same package at the same place, recorded at the same moment.
        const counted = await deliver(6), begunA = await begin([counted]);
        const [countA, deliveryA] = await together(round, commit(begunA, { [counted]: 5 }), () => receive(writer, 2) as unknown as Promise<Answer>);
        expect(deliveryA.error).toBeNull();
        expect(stock(lotOf((deliveryA.data as { receipt_id: string }).receipt_id))).toBe(2);
        if (countA.error) { expect(countA.error.message).toBe(MOVED); expect(stock(counted)).toBe(6); await again(counted, 5); } else expect(stock(counted)).toBe(5);
        winners.push(countA.error ? "delivery" : "count");

        // (b) A count against a bottle of a neighbouring delivery opened at the same moment.
        const [mine, neighbour] = [await deliver(6), await deliver(4)], begunB = await begin([mine]);
        const [countB, openB] = await together(round, commit(begunB, { [mine]: 5 }), open(neighbour));
        expect(openB.error).toBeNull();
        expect(stock(neighbour)).toBe(4);
        if (countB.error) { expect(countB.error.message).toBe(MOVED); expect(stock(mine)).toBe(6); await again(mine, 5); } else expect(stock(mine)).toBe(5);
        winners.push(countB.error ? "open" : "count");

        // (c) Two counts of neighbouring deliveries, begun together, each changing its own number: exactly one is recorded.
        const [left, right] = [await deliver(6), await deliver(4)], [begunL, begunR] = [await begin([left]), await begin([right])];
        const [countL, countR] = await together(round, commit(begunL, { [left]: 5 }), commit(begunR, { [right]: 3 }));
        expect([countL.error, countR.error].filter(error => error === null)).toHaveLength(1);
        const loser = countL.error ?? countR.error;
        expect(loser?.message).toBe(MOVED);
        expect([stock(left), stock(right)]).toEqual(countL.error ? [6, 3] : [5, 4]);
        await again(countL.error ? left : right, countL.error ? 5 : 3);
        winners.push(countL.error ? "right" : "left");
      }
      console.log(`race winners: ${winners.join(" ")}`);
    });
  });
});
