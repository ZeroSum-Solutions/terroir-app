// @vitest-environment node
//
// Live proof of the bounded stock summary (migration 0174) on the local
// synthetic stack, through the real port over a signed-in client:
//   - a small venue made through the real receive, materialize and service
//     commands: the stock tools give the same answers from the summary as from
//     the full bottle read;
//   - the same venue at exactly 1,001 and exactly 10,000 live bottles: the full
//     read returns each one, in order, from the function of migration 0186;
//   - the same venue grown to at least 50,000 tracked bottles, 49,990 of them
//     live: the full read refuses (more than 10,000 bottles) as too large, which
//     needs migration 0186; the summary answers, and the 95th percentile of the
//     agent stock read stays under one second.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over RUN_PILOT_FRESH_LIVE_TESTS=1,
// FRESH_CANDIDATE_* and its verification marker (see src/adapters/agents/context/live.test-helper.ts). Live
// variables handed over any other way fail the file at load; with none the suite
// is skipped, and a skip is not a pass.
//
// ADMINISTRATIVE ACCESS: owner SQL only switches to the signed-in person's role
// and claims to run the real receive, materialize and service commands in bulk,
// and reads back ids. The service grant it needs is raised through the undo
// journal and restored when the test finishes. Every read runs on a signed-in
// client: never an administrative one. Receipts commit, so the ledger keeps the
// run's synthetic rows under its own ids (see withLedgerFixture).
import { describe, expect, test } from "vitest";

import { readStockSummary } from "@/adapters/pilot/stock-query/stock-summary";
import { SUMMARY_MISSING } from "@/adapters/pilot/stock-query/stock-venue.test-helper";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { StockTooLargeError } from "@/domains/custody/stock-read";
import { createReadToolRegistry, ToolRefusal, type ToolContext, type ToolScope } from "@/domains/agents/tools";
import { context, fakePorts } from "@/domains/agents/tools/fixtures.test-helper";
import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { actorIdOf, ownerQuery, ownerSql, raiseGrantFlags, runLive, signIn, withLedgerFixture } from "../context/live.test-helper";
import { createStockReadPort, custodyScope } from "./stock-ports";

const NOW = new Date("2026-06-15T12:00:00.000Z");
const now = () => NOW;
/**
 * The most bottles in a lot. The projection check of 0154 rescans a lot's bottles for every bottle written, so making a
 * lot costs time in proportion to the square of its size: 250 per lot seeds the large venue in minutes, not an hour.
 */
const PER_LOT = 250;
/**
 * The large venue's lots, as [lots, bottles in each], one owner transaction a pair: 200 lots in all. The small venue shows
 * 3 bottles, so the first two groups end at exactly 1,001 and exactly 10,000, where the full read is checked.
 */
const TO_1001 = [[3, PER_LOT], [1, 248]] as const;
const TO_10000 = [[20, PER_LOT], [15, PER_LOT], [1, 249]] as const;
const TO_50000 = Array.from({ length: 8 }, () => [20, PER_LOT] as const);
const SEEDED = [...TO_1001, ...TO_10000, ...TO_50000].reduce((sum, [lots, each]) => sum + lots * each, 0);
/** An owner transaction slower than this stops the run early. */
const BATCH_BUDGET_MS = 120_000;
/** Open bottles in the large venue, and how many of them are poured out and closed again. */
const OPENED = 40;
const CLOSED = 10;
const RUNS = 20;

type Rpc = (name: string, args: Record<string, unknown>) => PromiseLike<unknown>;

/** The signed-in client, but the summary function reports itself missing: the port takes the full read. */
function fullReadClient(client: ReceivingDb): ReceivingDb {
  const real = client as unknown as { from: unknown; rpc: Rpc };
  return {
    from: (real.from as (view: string) => unknown).bind(client),
    rpc: (name: string, args: Record<string, unknown>) => name === "pilot_stock_summary"
      ? Promise.resolve({ data: null, error: SUMMARY_MISSING })
      : real.rpc.call(client, name, args),
  } as unknown as ReceivingDb;
}

/** The signed-in client, noting the name of every function and table it is asked for. */
function notingClient(client: ReceivingDb) {
  const real = client as unknown as { from: (table: string) => unknown; rpc: Rpc };
  const asked: string[] = [];
  const noting = {
    from: (table: string) => { asked.push(table); return real.from(table); },
    rpc: (name: string, args: Record<string, unknown>) => { asked.push(name); return real.rpc(name, args); },
  };
  return { client: noting as unknown as ReceivingDb, asked };
}

/** Runs `body` as the signed-in person: their role and claims, the real commands, one owner transaction. */
function asPerson(seeded: PilotFreshFixture, body: string): void {
  const claims = JSON.stringify({ sub: seeded.actors.a1Cost.id, role: "authenticated" });
  ownerSql(`set local role authenticated;
select set_config('request.jwt.claims', ${sqlLiteral(claims)}, true);
${body}
reset role;`);
}

/** Receives `lots` lots of `perLot` packages and materializes each into bottles. */
function receiveAndMaterialize(seeded: PilotFreshFixture, lots: number, perLot: number): void {
  const business = sqlLiteral(seeded.ids.businesses.a);
  const venue = sqlLiteral(seeded.ids.venues.a1);
  asPerson(seeded, `do $seed$
declare v_receipt jsonb; v_lot uuid;
begin
 for i in 1..${lots} loop
  v_receipt := public.pilot_commit_receipt(${business}::uuid, ${venue}::uuid, gen_random_uuid(), jsonb_build_object(
   'version', 1, 'kind', 'receive', 'source_ref', 'stock summary live', 'approval_id', ${sqlLiteral(seeded.ids.catalog.approvalId)},
   'package_id', ${sqlLiteral(seeded.ids.catalog.packageId)}, 'package_count', '${perLot}', 'cost', null));
  select lot_id into v_lot from public.stock_cellar where receipt_id = (v_receipt->>'receipt_id')::uuid;
  perform public.pilot_materialize_bottles(${business}::uuid, ${venue}::uuid, gen_random_uuid(),
   jsonb_build_object('version', 1, 'lotId', v_lot));
 end loop;
end $seed$;`);
}

/** Opens `opened` sealed bottles, then pours out and closes the first `closed` of them, through the real service command. */
function openAndClose(seeded: PilotFreshFixture, opened: number, closed: number): void {
  const business = sqlLiteral(seeded.ids.businesses.a);
  const venue = sqlLiteral(seeded.ids.venues.a1);
  const actor = sqlLiteral(actorIdOf(seeded, "a1Cost"));
  asPerson(seeded, `do $service$
declare v_ids uuid[]; v_kind text; v_command jsonb; v_pour jsonb;
begin
 select array_agg(id order by id) into v_ids from (select b.id from public.physical_bottles b
  where b.owner_tenant_id = ${business}::uuid and b.venue_id = ${venue}::uuid and not b.retired and b.status = 'sealed'
  order by b.id limit ${opened}) t;
 for i in 1..coalesce(array_length(v_ids, 1), 0) + ${closed} loop
  v_kind := case when i <= array_length(v_ids, 1) then 'open' else 'close' end;
  select jsonb_build_object('version', 1, 'operationKey', gen_random_uuid(), 'actorId', ${actor}, 'tenantId', ${business},
   'venueId', ${venue}, 'bottleId', s.bottle_id, 'lotId', s.lot_id, 'wineId', s.wine_id, 'capturedCapacityMl', s.captured_capacity_ml,
   'expectedVersion', s.state_version, 'expectedRemainingMl', s.remaining_ml, 'expectedStatus', s.status, 'kind', v_kind)
   || case when v_kind = 'open' then '{"preservationMethod":"none"}'::jsonb else '{}'::jsonb end into v_command
  from public.pilot_stock_bottles s
  where s.bottle_id = v_ids[case when v_kind = 'open' then i else i - array_length(v_ids, 1) end];
  if v_kind = 'close' then
   -- A bottle closes only once it is empty: pour out what is left first, then close at the new version.
   v_pour := v_command || jsonb_build_object('operationKey', gen_random_uuid(), 'kind', 'pour', 'amountMl', v_command->'expectedRemainingMl');
   perform public.pilot_commit_physical_service(${business}::uuid, ${venue}::uuid, (v_pour->>'operationKey')::uuid, v_pour);
   select v_command || jsonb_build_object('expectedVersion', s.state_version, 'expectedRemainingMl', s.remaining_ml) into v_command
   from public.pilot_stock_bottles s where s.bottle_id = (v_command->>'bottleId')::uuid;
  end if;
  perform public.pilot_commit_physical_service(${business}::uuid, ${venue}::uuid, (v_command->>'operationKey')::uuid, v_command);
 end loop;
end $service$;`);
}

/**
 * Seeding runs psql synchronously, so for minutes this process does not notice that the gateway closed its idle
 * connection. A request sent straight after goes out on that dead connection and never arrives.
 */
const seeIdleConnectionsClose = () => new Promise((resolve) => setTimeout(resolve, 100));

async function outcome(run: () => Promise<unknown>) {
  try {
    return { ok: await run() };
  } catch (error) {
    return { refused: error instanceof ToolRefusal ? error.code : (error as Error).message };
  }
}

/** The summary read, with the database's own error in the message when it is refused. */
async function summaryOf(client: ReceivingDb, scope: ToolScope) {
  return readStockSummary(client, custodyScope(scope), now).catch((error: unknown) => {
    throw new Error(`summary refused: ${(error as Error).message} ${JSON.stringify((error as { cause?: unknown }).cause ?? null)}`);
  });
}

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)];
}

describe.skipIf(!runLive).sequential("agent stock summary in the database (live)", () => {
  test("the same answers as the full read on a small venue; at least 50,000 tracked bottles answered with p95 under a second", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a;
      const { a1 } = seeded.ids.venues;
      const scope: ToolScope = { businessId: business, venueId: a1, actorId: actorIdOf(seeded, "a1Cost"), actorUserId: seeded.actors.a1Cost.id };
      const base = context({ maxRows: 50, place: { businessId: business, venueId: a1 } });
      const as = (ctx: ToolContext): ToolContext => ({ ...ctx, actor: { ...ctx.actor, userId: scope.actorUserId, memberId: scope.actorId } });
      const client = await signIn(seeded, "a1Cost");
      const db = client as unknown as ReceivingDb;
      const fullDb = fullReadClient(db);
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service"]);

      // The small venue: three lots, one materialized, bottles open, closed and sealed.
      receiveAndMaterialize(seeded, 1, 4);
      markCommitted();
      asPerson(seeded, `do $more$ begin
 perform public.pilot_commit_receipt(${sqlLiteral(business)}::uuid, ${sqlLiteral(a1)}::uuid, gen_random_uuid(), jsonb_build_object(
  'version', 1, 'kind', 'receive', 'source_ref', 'stock summary live', 'approval_id', ${sqlLiteral(seeded.ids.catalog.approvalId)},
  'package_id', ${sqlLiteral(seeded.ids.catalog.packageId)}, 'package_count', '3', 'cost', null));
end $more$;`);
      openAndClose(seeded, 2, 1);

      const answers = async (stockDb: ReceivingDb) => {
        const registry = () => createReadToolRegistry({ ...fakePorts({}).ports, stock: createStockReadPort(stockDb, now), now });
        const out: Record<string, unknown> = {};
        for (const maxRows of [50, 3, 1]) {
          for (const input of [{}, { wineId: seeded.ids.catalog.wineId }, { packageId: seeded.ids.catalog.packageId }]) {
            out[`stock ${maxRows} ${JSON.stringify(input)}`] = await outcome(() => registry().run(as(context({ maxRows, place: base.place })), "stock_on_hand", input));
          }
        }
        out.describe = await outcome(() => registry().run(as(context({ place: base.place, entity: { kind: "wine", id: seeded.ids.catalog.wineId } })), "screen_describe_entity", {}));
        return out;
      };
      const small = await summaryOf(db, scope);
      expect(small).not.toBeNull();
      expect(small!.bottles.filter((row) => row.bottle.status === "open")).toHaveLength(1);
      const viaSummary = await answers(db);
      const viaFull = await answers(fullDb);
      expect(viaSummary).toEqual(viaFull);
      expect(Object.values(viaSummary).filter((value) => "ok" in (value as object)).length).toBeGreaterThanOrEqual(9);

      // The stock screen counts tracked bottles from balances. The database counts the bottles themselves: same number
      // per lot, for a signed-in person, with sealed, open and finished bottles and a lot never set up.
      const screen = await readPhysicalStock(db, custodyScope(scope), now);
      const { data: counted, error: countError } = await client.from("pilot_stock_lots").select("lot_id,materialized_count")
        .eq("owner_tenant_id", business).eq("venue_id", a1);
      expect(countError).toBeNull();
      const byLot = (rows: [string, number][]) => [...new Map(rows)].sort(([x], [y]) => (x < y ? -1 : 1));
      expect(byLot(screen.lots.map((lot) => [lot.lotId, lot.materializedCount])))
        .toEqual(byLot((counted ?? []).map((row) => [String(row.lot_id), Number(row.materialized_count)])));
      expect(new Set(screen.lots.map((lot) => lot.materializedCount))).toEqual(new Set([0, 4]));

      const grow = (batches: readonly (readonly [number, number])[]) => {
        for (const [lots, each] of batches) {
          const started = Date.now();
          receiveAndMaterialize(seeded, lots, each);
          const took = Date.now() - started;
          console.log(`stock summary live: ${lots} lots of ${each} bottles in ${took} ms`);
          if (took > BATCH_BUDGET_MS) throw new Error(`seed batch took ${took} ms, over the ${BATCH_BUDGET_MS} ms budget`);
        }
        ownerSql(`analyze public.physical_bottles, public.stock_lots, public.stock_balances;`);
      };
      // The full read through the data API: every live bottle once, as the table itself lists them, from the function of
      // migration 0186 (once for each of the two reads) and never from the bottle view.
      const readsExactly = async (count: number) => {
        const listed = ownerQuery(`select id from public.physical_bottles where owner_tenant_id = ${sqlLiteral(business)}
          and venue_id = ${sqlLiteral(a1)} and not retired and status in ('sealed', 'open') order by id`);
        expect(listed).toHaveLength(count);
        await seeIdleConnectionsClose();
        const noted = notingClient(db);
        const started = Date.now();
        const { bottles } = await readPhysicalStock(noted.client, custodyScope(scope), now);
        console.log(`stock summary live: full read of ${count} bottles in ${Date.now() - started} ms`);
        expect(bottles.map((row) => row.bottle.bottleId)).toEqual(listed);
        expect(noted.asked.filter((name) => name !== "stock_balances")).toEqual(["pilot_stock_live_bottles", "pilot_stock_live_bottles"]);
        const asked = Date.now();
        const { data } = await (db as unknown as { rpc: Rpc }).rpc("pilot_stock_live_bottles",
          { p_business_id: business, p_venue_id: a1, p_cap: 10_000 }) as { data: unknown };
        console.log(`stock summary live: one answer of ${count} bottles in ${Date.now() - asked} ms, ${Buffer.byteLength(JSON.stringify(data))} bytes`);
      };

      // The large venue: at least 50,000 tracked bottles, 49,990 of them live once 40 are opened and 10 of those closed again.
      const seedStarted = Date.now();
      grow(TO_1001);
      await readsExactly(1_001);
      grow(TO_10000);
      await readsExactly(10_000);
      grow(TO_50000);
      const serviceStarted = Date.now();
      openAndClose(seeded, OPENED, CLOSED);
      console.log(`stock summary live: opened ${OPENED} and closed ${CLOSED} in ${Date.now() - serviceStarted} ms`);
      ownerSql(`analyze public.physical_bottles, public.stock_lots, public.stock_balances;`);
      console.log(`stock summary live: seeded ${SEEDED} bottles in ${Date.now() - seedStarted} ms`);
      const [bottles] = ownerQuery(`select count(*) from public.physical_bottles
        where owner_tenant_id = ${sqlLiteral(business)} and venue_id = ${sqlLiteral(a1)} and not retired`);
      expect(Number(bottles)).toBe(SEEDED + 4);
      expect(SEEDED + 4).toBeGreaterThanOrEqual(50_000);

      // The full read refuses at this size because the venue is too large, not because it ran out of time. (The stock route
      // turns that error into a 413: route.test.ts.) Without migration 0186 it times out first, and this fails.
      await seeIdleConnectionsClose();
      const fullStarted = Date.now();
      const over = notingClient(db);
      const refused = readPhysicalStock(over.client, custodyScope(scope), now);
      refused.catch((error: Error) => console.log(`stock summary live: full read refused: ${error.message} ${JSON.stringify(error.cause ?? null)}`));
      await expect(refused).rejects.toBeInstanceOf(StockTooLargeError);
      expect(over.asked).toEqual(["pilot_stock_live_bottles"]);
      console.log(`stock summary live: full read refused after ${Date.now() - fullStarted} ms`);
      expect("refused" in await outcome(() => createStockReadPort(fullDb, now).readStock(scope))).toBe(true);
      const large = await summaryOf(db, scope);
      expect(large).not.toBeNull();
      // Tracked bottles per lot, from the balance-derived groups: every bottle the two seeds made.
      const perLot = new Map(large!.lots.map((lot) => [lot.lotId, lot.materializedCount]));
      expect([...perLot.values()].reduce((sum, n) => sum + n, 0)).toBe(SEEDED + 4);
      expect(large!.bottles.filter((row) => row.bottle.status === "open")).toHaveLength(OPENED - CLOSED + 1);

      // The agent stock read and the stock tool on the large venue: p95 under one second.
      const reads: number[] = [];
      const tools: number[] = [];
      for (let run = 0; run < RUNS; run++) {
        const started = Date.now();
        await createStockReadPort(db, now).readStock(scope);
        reads.push(Date.now() - started);
        const toolStarted = Date.now();
        const answer = await createReadToolRegistry({ ...fakePorts({}).ports, stock: createStockReadPort(db, now), now })
          .run(as(base), "stock_on_hand", {});
        tools.push(Date.now() - toolStarted);
        expect(answer).toBeDefined();
      }
      const ms = (values: number[]) => `p50 ${percentile(values, 0.5)} ms, p95 ${percentile(values, 0.95)} ms, max ${Math.max(...values)} ms`;
      console.log(`stock summary live: agent stock read (${RUNS}) ${ms(reads)}; stock_on_hand tool (${RUNS}) ${ms(tools)}`);
      expect(percentile(reads, 0.95)).toBeLessThan(1000);
      expect(percentile(tools, 0.95)).toBeLessThan(1000);

      // A signed-in person with no grant at this venue is refused by the function's scope check or sees nothing.
      const outsider = await signIn(seeded, "noGrant");
      const theirs = await outcome(() => readStockSummary(outsider as unknown as ReceivingDb,
        custodyScope({ ...scope, actorUserId: seeded.actors.noGrant.id }), now));
      expect(JSON.stringify(theirs)).not.toContain(seeded.ids.catalog.wineId.toLowerCase());
    });
  }, 1_800_000);
});
