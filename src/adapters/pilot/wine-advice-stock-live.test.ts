// @vitest-environment node
//
// Live checks for the stock Discover reads, through the real PostgREST, Auth and row-level security, with ordinary
// signed-in clients and the shipped adapters only. wine-advice-stock.test.ts covers the order of the reads with made-up
// tables; this file proves that the ledger's versions can be read by staff, that they move with each change, and that
// the filters reach the venue and the wine through the tables they are joined from.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header).
// With no live variables the suite is skipped, and a skip is not a pass.
//
// CLEANUP: stock history is immutable, so the fixture's rows stay in the local stack under this run's own ids once a
// receipt commits. The raised can_service flags are journaled and restored.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { actorIdOf, ownerQuery, raiseGrantFlags, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createHistoryUndoRequest } from "@/domains/custody/bottle-history";
import { createServiceCommand } from "@/domains/custody/physical-command";
import { createDisposalCommand } from "@/domains/custody/write-off";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { readBottleHistory } from "./bottle-history";
import { commitPhysicalRequest } from "./physical-ledger";
import { readAdviceCandidates } from "./wine-advice-read";

/** Lots of one bottle received only to time the read. Every one stays for good, so raise this for one local run and put it back. */
const TIMED_LOTS = 2;

/**
 * The reader's own client, with a stop between its two stock views: `gap` runs after the sealed counts were read and before
 * the open bottles are, once for each try. The change in it is made by somebody else, on another connection.
 */
function watched(client: ReceivingDb, gap: (attempt: number) => Promise<unknown> = async () => undefined) {
  const seen = { tries: 0, requests: 0 };
  let last = "";
  const from = (table: string) => ({
    select(columns: string) {
      const between = last === "stock_cellar" && table === "pilot_stock_bottles";
      last = table;
      // Every filter gives back this same query, and awaiting it is what sends it.
      const query = client.from(table).select(columns), send = query.then.bind(query);
      query.then = ((done, failed) => (between ? gap(seen.tries += 1) : Promise.resolve())
        .then(() => { seen.requests += 1; return new Promise((answer, lost) => { void send(answer, lost); }); })
        .then(done as (answer: unknown) => unknown, failed)) as typeof query.then;
      return query;
    },
  });
  return { client: { from } as unknown as ReceivingDb, seen };
}

describe.skipIf(!runLive).sequential("the stock Discover reads against the live schema, RLS and Auth", () => {
  test("counts what is there, notices a colleague's change between its reads, and refuses a stock that keeps moving", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues, wine = seeded.ids.catalog.packageId.toLowerCase();
      const place = { tenantId: business.toLowerCase(), venueId: a1.toLowerCase() };
      // The reader may not see costs. The colleague does the work, in a session of their own.
      const reader = await signIn(seeded, "a1") as unknown as ReceivingDb;
      const asReader = { actorUserId: seeded.actors.a1.id, actorId: actorIdOf(seeded, "a1"), ...place };
      const session = await signIn(seeded, "a1Cost"), colleague = session as unknown as ReceivingDb;
      const colleagueId = seeded.actors.a1Cost.id, scope = { actorId: actorIdOf(seeded, "a1Cost"), ...place };
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service"]);

      const receive = async (count: number) => {
        const receipt = await session.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1, p_operation_key: randomUUID(),
          p_command: { version: 1, kind: "receive", source_ref: "discover stock live", approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: String(count) } });
        expect(receipt.error).toBeNull();
        markCommitted();
        return (receipt.data as { receipt_id: string }).receipt_id;
      };
      const [lotId] = ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral(await receive(8))}`);
      const made = await session.rpc("pilot_materialize_bottles", { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 1, lotId } });
      expect(made.error).toBeNull();
      const [first, second, third, fourth, fifth, sixth] = (made.data as { bottleIds: string[] }).bottleIds;

      const history = (bottleId: string) => readBottleHistory(colleague, colleagueId, scope, bottleId);
      const serve = async (bottleId: string, input: { kind: "open"; preservationMethod: "none" } | { kind: "pour"; amountMl: number }) => {
        const command = createServiceCommand((await history(bottleId)).bottle, scope, { operationKey: randomUUID(), ...input });
        await commitPhysicalRequest(colleague, { version: 1, actorUserId: colleagueId, scope, operationKey: command.operationKey, action: "service", command });
      };
      const open = (bottleId: string) => serve(bottleId, { kind: "open", preservationMethod: "none" });
      const pour = (bottleId: string, amountMl: number) => serve(bottleId, { kind: "pour", amountMl });
      const sell = async (bottleId: string) => {
        const command = createDisposalCommand((await history(bottleId)).bottle, scope, { operationKey: randomUUID(), kind: "sell_bottle" });
        await commitPhysicalRequest(colleague, { version: 1, actorUserId: colleagueId, scope, operationKey: command.operationKey, action: "write_off", command });
      };
      const undoLast = async (bottleId: string) => {
        const ended = await history(bottleId);
        await commitPhysicalRequest(colleague, createHistoryUndoRequest(ended, ended.events.at(-1)!.eventId, randomUUID(), true, colleagueId, scope, bottleId));
      };
      /** What Discover says is there, and how many tries it took. */
      const read = async (only: string | undefined, gap?: (attempt: number) => Promise<unknown>) => {
        const { client, seen } = watched(reader, gap);
        const found = await readAdviceCandidates(client, asReader, only);
        return { stock: found.map((item) => [item.packageId, item.sealedPackages, item.openBottles]), tries: seen.tries };
      };
      const once = (change: () => Promise<unknown>) => async (attempt: number) => { if (attempt === 1) await change(); };

      // Eight bottles: one open, one opened and emptied, two sold whole, four sealed.
      await open(first); await pour(first, 100);
      await open(second); await pour(second, (await history(second)).bottle.remainingMl);
      await sell(third); await sell(fourth);
      for (const only of [undefined, wine]) expect(await read(only)).toEqual({ stock: [[wine, 4, 1]], tries: 1 });

      // A bottle is opened between the reads, and then a sale is undone between them. Each is noticed and read again.
      expect(await read(undefined, once(() => open(fifth)))).toEqual({ stock: [[wine, 3, 2]], tries: 2 });
      expect(await read(wine, once(() => undoLast(third)))).toEqual({ stock: [[wine, 4, 2]], tries: 2 });
      expect(await read(wine, once(() => open(sixth)))).toEqual({ stock: [[wine, 3, 3]], tries: 2 });
      expect(await read(undefined, once(() => undoLast(fourth)))).toEqual({ stock: [[wine, 4, 3]], tries: 2 });

      // A pour changes no count of bottles, only the wine left in one. Three in a row end the read; then it is right again.
      for (const only of [undefined, wine]) {
        const { client, seen } = watched(reader, () => pour(first, 10));
        await expect(readAdviceCandidates(client, asReader, only)).rejects.toThrow("advice_stock_changing");
        expect(seen.tries).toBe(3);
        expect(await read(only)).toEqual({ stock: [[wine, 4, 3]], tries: 1 });
      }
      // A change to this wine doesn't disturb a read of another one.
      expect(await read(randomUUID(), () => pour(first, 10))).toEqual({ stock: [], tries: 1 });
      // Someone without access to the venue is refused, and never told the stock is empty.
      const outsider = await signIn(seeded, "noGrant") as unknown as ReceivingDb;
      await expect(readAdviceCandidates(outsider, { ...asReader, actorUserId: seeded.actors.noGrant.id, actorId: actorIdOf(seeded, "noGrant") })).rejects.toThrow("discover_no_access");

      for (let lot = 0; lot < TIMED_LOTS; lot += 1) await receive(1);
      const [versions] = ownerQuery(`select count(*) from public.stock_balances b join public.stock_accounts a on a.id = b.account_id
        where b.owner_tenant_id = ${sqlLiteral(business)} and a.kind in ('available_sealed', 'opened_packages', 'opened_volume')`);
      for (const only of [undefined, wine]) {
        const times: number[] = [];
        let requests = 0;
        for (let run = 0; run < 7; run += 1) {
          const { client, seen } = watched(reader), started = Date.now();
          const found = await readAdviceCandidates(client, asReader, only);
          times.push(Date.now() - started);
          expect(found).toMatchObject([{ sealedPackages: 4 + TIMED_LOTS, openBottles: 3 }]);
          requests = seen.requests;
        }
        console.info(`${only ? "one wine" : "whole list"}: ${TIMED_LOTS + 1} lots, ${versions} versions, ${requests} requests, ms ${times.join(" ")}`);
      }
    });
  }, 300_000);
});
