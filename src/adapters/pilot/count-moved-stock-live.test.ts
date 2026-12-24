// @vitest-environment node
//
// Live checks for migration 0191 through the real PostgREST, Auth and row-level security, with ordinary signed-in
// clients. A sealed count is refused when stock of its package moved after it began; that is only sound if the count and
// every other writer of stock at the place take turns, which they do on the venue row. supabase/tests/0191_count_moved_stock.sql
// proves each refusal in one rolled-back transaction; only a run with two connections can show that the turns hold.
//
// Two signed-in people at the same place, each with a grant of their own, so that the lock on a person's grant cannot be
// what keeps their commands apart. A count and a reversal, delivery or opened bottle are sent together; a person's commands
// also each have to wait for the venue row, shown by holding that one row from a third connection.
//
// What each interleaving may end in (a delivery or an opened bottle is recorded in both; only the count differs):
//  - the writer first: the count is refused with PHYSICAL_COUNT_STOCK_MOVED and changes nothing, and a new count works;
//  - the count first: both are recorded.
// Those two are outcome checks: a missing lock also gives "both recorded", which is a valid order. What proves the lock is
// (1) the hold: the database names every command as waiting for the held venue row, and (2) two counts of neighbouring deliveries, each posting a
// change, begun together and sent while the row is held so that both are in flight at once: they cannot both be recorded.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header). With no live
// variables the suite is skipped, and a skip is not a pass.
// CLEANUP: stock history is immutable, so the fixture's rows stay once the first receipt commits. The raised grant flags
// are journaled and restored. The hold writes nothing.
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vitest";

import {
  actorIdOf, holdVenueRow, ownerQuery, raiseGrantFlags, runLive, signIn, venueHoldIsOn, withLedgerFixture,
} from "@/adapters/agents/context/live.test-helper";
import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

const ROUNDS = 4;
const HOLD_SECONDS = 3;
const MOVED = "PHYSICAL_COUNT_STOCK_MOVED";
const refusal = (answer: Answer) => [answer.error?.code, answer.error?.message];
/** Sessions that wait for the venue row held under this tag, directly or behind another that waits for it. */
const waitersOn = (tag: string) => Number(ownerQuery(`with recursive queue(pid) as (
  select pid from pg_stat_activity where wait_event = 'PgSleep' and pid <> pg_backend_pid() and query like ${sqlLiteral(`%/* ${tag} */%`)}
  union select w.pid from queue q join pg_stat_activity w on q.pid = any(pg_blocking_pids(w.pid))) select count(*) - 1 from queue`)[0]);

type Lot = { lotId: string; custodyLocationId: string; packageCount: number; postingVersion: number };
type Begun = { sessionId: string; lots: Lot[] };
type Answer = { error: { message: string; code?: string } | null; data: unknown };
type Person = { client: SupabaseClient; actorId: string };
type Send = () => Promise<Answer>;

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function setUp(seeded: PilotFreshFixture, markCommitted: () => void) {
  const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues, { catalog } = seeded.ids;
  // The receiving operator and the owner: two actors, so two grants.
  const [counter, writer]: Person[] = await Promise.all((["a1", "a1Cost"] as const).map(async name =>
    ({ client: await signIn(seeded, name), actorId: actorIdOf(seeded, name) })));
  raiseGrantFlags(seeded, "a1", a1, ["can_service", "can_count"]);
  raiseGrantFlags(seeded, "a1Cost", a1, ["can_service", "can_count", "can_manage_places", "can_place_sealed"]);
  const scopeOf = (who: Person) => ({ actorId: who.actorId, tenantId: business.toLowerCase(), venueId: a1.toLowerCase() });
  const send = async (who: Person, rpc: string, operationKey: string, command: object): Promise<Answer> =>
    (await who.client.rpc(rpc, { [rpc === "pilot_commit_receipt" ? "p_business_id" : "p_tenant_id"]: business, p_venue_id: a1, p_operation_key: operationKey, p_command: command })) as Answer;

  const receive = (who: Person, packages: number): Send => () => send(who, "pilot_commit_receipt", randomUUID(), { version: 1, kind: "receive",
    source_ref: "count moved stock live", approval_id: catalog.approvalId, package_id: catalog.packageId, package_count: String(packages) });
  const reverse = (who: Person, receiptId: string): Send => () => send(who, "pilot_commit_receipt", randomUUID(), { version: 1, kind: "reverse",
    receipt_id: receiptId, source_ref: "count moved stock live", reason: "delivered to the wrong place" });
  const lotOf = (receiptId: string) => ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
    join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral(receiptId)}`)[0];
  const receiptOf = (answer: Answer) => (answer.data as { receipt_id: string }).receipt_id;
  // A delivery of the shared package with its bottles set up, as the set-up screen does.
  const deliver = async (packages: number) => {
    const received = await receive(writer, packages)();
    expect(received.error).toBeNull();
    markCommitted();
    const lotId = lotOf(receiptOf(received));
    expect((await send(writer, "pilot_materialize_bottles", randomUUID(), { version: 1, lotId })).error).toBeNull();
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
  // A bottle of the delivery opened by the owner.
  const open = (lotId: string): Send => {
    const bottle = sealedBottle(lotId), operationKey = randomUUID();
    return () => send(writer, "pilot_commit_physical_service", operationKey, { version: 1, operationKey, ...scopeOf(writer), bottleId: bottle.bottleId, lotId,
      wineId: bottle.wineId, capturedCapacityMl: bottle.capturedCapacityMl, expectedVersion: bottle.expectedVersion, expectedRemainingMl: bottle.expectedRemainingMl,
      expectedStatus: "sealed", kind: "open", preservationMethod: "none" });
  };
  // A count session over some deliveries at their place, begun and later sent by the same person.
  const beginSend = (who: Person, lotIds: string[]): Send => () => send(who, "pilot_begin_count", randomUUID(), { version: 2, bottleIds: [],
    lotLocations: lotIds.map(lotId => ({ lotId, custodyLocationId: ownerQuery(`select custody_location_id from public.physical_bottles
      where lot_id = ${sqlLiteral(lotId)} and not retired limit 1`)[0] })) });
  const begin = async (who: Person, lotIds: string[]) => {
    const begun = await beginSend(who, lotIds)();
    expect(begun.error).toBeNull();
    return begun.data as Begun;
  };
  const commit = (who: Person, begun: Begun, targets: Record<string, number>): Send => {
    const operationKey = randomUUID();
    return () => send(who, "pilot_commit_count", operationKey, { version: 2, operationKey, ...scopeOf(who), kind: "physical_count", sessionId: begun.sessionId,
      entries: [], sealedEntries: begun.lots.map(lot => ({ lotId: lot.lotId, custodyLocationId: lot.custodyLocationId, expectedPostingVersion: lot.postingVersion,
        expectedPackages: lot.packageCount, targetPackages: targets[lot.lotId], note: null })) });
  };
  // A count the person sends again after a refusal, from a new session, goes through.
  const again = async (who: Person, lotId: string, target: number) => {
    expect((await commit(who, await begin(who, [lotId]), { [lotId]: target })()).error).toBeNull();
    expect(stock(lotId)).toBe(target);
  };
  // Both sent at the same moment, in an order that changes with the round; answers come back in the order named.
  const together = async (round: number, first: Send, second: Send): Promise<[Answer, Answer]> => {
    if (round % 2 === 0) return Promise.all([first(), second()]);
    const [b, a] = await Promise.all([second(), first()]);
    return [a, b];
  };

  // Holds the venue row from a third connection, runs `body` once it is held, and reports the most commands seen waiting for
  // it at once. The database names who waits for whom, so a slow command that takes no lock can't pass for one that waits.
  const whileVenueHeld = async <T>(body: () => Promise<T>): Promise<{ result: T; waiting: number }> => {
    const tag = `hold_${randomUUID().replaceAll("-", "")}`;
    const held = holdVenueRow(a1, HOLD_SECONDS, tag);
    held.catch(() => undefined);
    for (let waitedMs = 0; !venueHoldIsOn(tag); waitedMs += 150) {
      if (waitedMs > 20_000) throw new Error("the hold never took the venue row");
      await pause(150);
    }
    let ended = false, waiting = 0;
    const running = body().finally(() => { ended = true; });
    running.catch(() => undefined);
    while (!ended && venueHoldIsOn(tag)) { waiting = Math.max(waiting, waitersOn(tag)); await pause(100); }
    const result = await running;
    await held;
    return { result, waiting };
  };
  const waitsForVenue = async (name: string, command: Send) => {
    const { result, waiting } = await whileVenueHeld(command);
    expect(result.error, name).toBeNull();
    expect(waiting, `${name} was not seen waiting for the venue row`).toBe(1);
  };
  // A place under the delivery's own, and a sealed bottle of the delivery moved there by the owner.
  const move = async (lotId: string): Promise<Send> => {
    const [parentId, packageId] = ownerQuery(`select concat_ws('|', b.custody_location_id, l.package_id) from public.physical_bottles b
      join public.stock_lots l on l.id = b.lot_id where b.lot_id = ${sqlLiteral(lotId)} and not b.retired limit 1`)[0].split("|");
    const placeId = randomUUID(), bottle = sealedBottle(lotId);
    expect((await send(writer, "pilot_commit_venue_place", randomUUID(), { version: 1, kind: "create", placeId, parentId, placeKind: "bin", name: `Bin ${placeId.slice(0, 8)}` })).error).toBeNull();
    return () => send(writer, "pilot_commit_venue_place", randomUUID(), { version: 1, kind: "move", ...bottle, lotId, packageId, expectedStatus: "sealed",
      expectedRetired: false, sourcePlaceId: parentId, destinationPlaceId: placeId, reason: "Synthetic move", confirmsSameBottlePresent: true });
  };
  return { counter, writer, receive, reverse, deliver, receiptOf, lotOf, stock, open, move, begin, beginSend, commit, again, together, whileVenueHeld, waitsForVenue };
}

describe.skipIf(!runLive).sequential("a sealed count against other writers of the same package, live", () => {
  test("delivery, reversal, opened bottle, moved bottle, count start and count commit each wait for the venue row", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const t = await setUp(seeded, markCommitted);
      await t.waitsForVenue("a delivery", t.receive(t.writer, 1));
      const received = await t.receive(t.writer, 1)();
      expect(received.error).toBeNull();
      await t.waitsForVenue("a reversal", t.reverse(t.writer, t.receiptOf(received)));
      await t.waitsForVenue("an opened bottle", t.open(await t.deliver(3)));
      await t.waitsForVenue("a moved bottle", await t.move(await t.deliver(3)));
      await t.waitsForVenue("a count start", t.beginSend(t.counter, [await t.deliver(3)]));
      const lot = await t.deliver(3), begun = await t.begin(t.counter, [lot]);
      await t.waitsForVenue("a count commit", t.commit(t.counter, begun, { [lot]: 2 }));
    });
  }, 300_000);

  test("a delivery, an opened bottle of a neighbouring delivery and a neighbouring count each end in one serial order", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const t = await setUp(seeded, markCommitted);
      const winners: string[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        // (a) A count against a delivery of the same package at the same place, recorded at the same moment.
        const counted = await t.deliver(6), begunA = await t.begin(t.counter, [counted]);
        const [countA, deliveryA] = await t.together(round, t.commit(t.counter, begunA, { [counted]: 5 }), t.receive(t.writer, 2));
        expect(deliveryA.error).toBeNull();
        expect(t.stock(t.lotOf(t.receiptOf(deliveryA)))).toBe(2);
        if (countA.error) { expect(refusal(countA)).toEqual(["PT409", MOVED]); expect(t.stock(counted)).toBe(6); await t.again(t.counter, counted, 5); } else expect(t.stock(counted)).toBe(5);
        winners.push(countA.error ? "delivery" : "count");

        // (b) A count against a bottle of a neighbouring delivery opened at the same moment. The opened bottle leaves the sealed stock.
        const [mine, neighbour] = [await t.deliver(6), await t.deliver(4)], begunB = await t.begin(t.counter, [mine]);
        const [countB, openB] = await t.together(round, t.commit(t.counter, begunB, { [mine]: 5 }), t.open(neighbour));
        expect(openB.error).toBeNull();
        expect(t.stock(neighbour)).toBe(3);
        if (countB.error) { expect(refusal(countB)).toEqual(["PT409", MOVED]); expect(t.stock(mine)).toBe(6); await t.again(t.counter, mine, 5); } else expect(t.stock(mine)).toBe(5);
        winners.push(countB.error ? "open" : "count");

        // (c) Two counts of neighbouring deliveries by two people, begun together, each changing its own number, both sent while
        // the venue row is held so that both are in flight at once: exactly one is recorded and the other is refused.
        const [left, right] = [await t.deliver(6), await t.deliver(4)];
        const [begunL, begunR] = [await t.begin(t.counter, [left]), await t.begin(t.writer, [right])];
        const { result: [countL, countR], waiting } = await t.whileVenueHeld(() => t.together(round, t.commit(t.counter, begunL, { [left]: 5 }), t.commit(t.writer, begunR, { [right]: 3 })));
        expect(waiting).toBe(2);
        expect([countL.error, countR.error].filter(error => error === null)).toHaveLength(1);
        expect(refusal(countL.error ? countL : countR)).toEqual(["PT409", MOVED]);
        expect([t.stock(left), t.stock(right)]).toEqual(countL.error ? [6, 3] : [5, 4]);
        await (countL.error ? t.again(t.counter, left, 5) : t.again(t.writer, right, 3));
        winners.push(countL.error ? "right" : "left");
      }
      console.log(`race winners: ${winners.join(" ")}`);
    });
  }, 300_000);
});
