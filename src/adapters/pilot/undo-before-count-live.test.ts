// @vitest-environment node
//
// Live checks for migration 0187 through the real PostgREST, Auth and row-level security, with ordinary signed-in
// clients: an older pour is not undone after a later count, and an undo racing a count never overwrites it.
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`. CLEANUP: stock history is immutable, so its rows stay.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { actorIdOf, ownerQuery, raiseGrantFlags, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { readBottleHistory } from "./bottle-history";

const ROUNDS = 8;

describe.skipIf(!runLive).sequential("undo before a count against the live schema, RLS and Auth", () => {
  test("a counted bottle keeps its level, also when the undo and the count are sent together", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues;
      const session = await signIn(seeded, "a1Cost"), other = await signIn(seeded, "a1Cost");
      const scope = { actorId: actorIdOf(seeded, "a1Cost"), tenantId: business.toLowerCase(), venueId: a1.toLowerCase() };
      const receipt = await session.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1, p_operation_key: randomUUID(),
        p_command: { version: 1, kind: "receive", source_ref: "undo before count live", approval_id: seeded.ids.catalog.approvalId,
          package_id: seeded.ids.catalog.packageId, package_count: String(ROUNDS + 1) } });
      expect(receipt.error).toBeNull();
      markCommitted();
      const [lotId] = ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral((receipt.data as { receipt_id: string }).receipt_id)}`);
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service", "can_count"]);
      const made = await session.rpc("pilot_materialize_bottles", { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 1, lotId } });
      expect(made.error).toBeNull();
      const bottles = (made.data as { bottleIds: string[] }).bottleIds;

      const now = async (id: string) => (await readBottleHistory(session as unknown as ReceivingDb, seeded.actors.a1Cost.id, scope, id)).bottle;
      const service = async (id: string, kind: string, extra: object) => {
        const s = await now(id), operationKey = randomUUID();
        return { operationKey, command: { version: 1, operationKey, ...scope, bottleId: s.bottleId, lotId: s.lotId, wineId: s.wineId, capturedCapacityMl: s.capturedCapacityMl,
          expectedVersion: s.stateVersion, expectedRemainingMl: s.remainingMl, expectedStatus: s.status, kind, ...extra } };
      };
      type Sent = Awaited<ReturnType<typeof service>>;
      const send = (client: typeof session, { operationKey, command }: Sent) =>
        client.rpc("pilot_commit_physical_service", { p_tenant_id: business, p_venue_id: a1, p_operation_key: operationKey, p_command: command });
      const must = async (sent: Sent) => { expect((await send(session, sent)).error).toBeNull(); return sent.operationKey; };
      const count = async (id: string, target: number) => {
        const begun = await other.rpc("pilot_begin_count", { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 2, bottleIds: [id], lotLocations: [] } });
        expect(begun.error).toBeNull();
        const { sessionId, bottles: [b] } = begun.data as { sessionId: string; bottles: Record<string, unknown>[] }, operationKey = randomUUID();
        return () => other.rpc("pilot_commit_count", { p_tenant_id: business, p_venue_id: a1, p_operation_key: operationKey, p_command: { version: 2, operationKey, ...scope,
          kind: "physical_count", sessionId, sealedEntries: [], entries: [{ bottleId: b.bottleId, lotId: b.lotId, wineId: b.wineId, capturedCapacityMl: b.capturedCapacityMl,
            expectedVersion: b.stateVersion, expectedRemainingMl: b.remainingMl, expectedStatus: "open", targetRemainingMl: target, note: null }] } });
      };
      const undoOf = (id: string, key: string, ml: number) => service(id, "undo", { reversalOfOperationKey: key, restoreMl: ml, confirmsSameBottlePresent: true });
      const poured = async (id: string) => {
        await must(await service(id, "open", { preservationMethod: "none" }));
        return must(await service(id, "pour", { amountMl: 100 }));
      };

      // One after the other: the count stands, and a pour after it can still be undone.
      const [first, ...raced] = bottles;
      const key = await poured(first), full = (await now(first)).remainingMl + 100;
      expect((await (await count(first, 150))()).error).toBeNull();
      expect((await send(session, await undoOf(first, key, 100))).error?.message).toBe("PHYSICAL_REVERSAL_INVALID");
      expect((await now(first)).remainingMl).toBe(150);
      const later = await must(await service(first, "pour", { amountMl: 50 }));
      await must(await undoOf(first, later, 50));
      expect((await now(first)).remainingMl).toBe(150);

      // Sent together over two connections: one of the two is recorded, never the undo on top of the count.
      const winners: string[] = [];
      for (const [index, id] of raced.entries()) {
        const pour = await poured(id), undo = await undoOf(id, pour, 100), commit = await count(id, 150);
        const sends = [() => send(session, undo), commit];
        const answers = await Promise.all((index % 2 ? sends : sends.toReversed()).map(run => run()));
        const [undone, counted] = index % 2 ? answers : answers.toReversed();
        expect([undone.error, counted.error].filter(error => error === null)).toHaveLength(1);
        expect((await now(id)).remainingMl).toBe(counted.error ? full : 150);
        // Whoever lost, a fresh undo after the count is refused.
        if (!counted.error) expect((await send(session, await undoOf(id, pour, 100))).error?.message).toBe("PHYSICAL_REVERSAL_INVALID");
        winners.push(counted.error ? "undo" : "count");
      }
      console.log(`race winners: ${winners.join(" ")}`);
    });
  });
});
