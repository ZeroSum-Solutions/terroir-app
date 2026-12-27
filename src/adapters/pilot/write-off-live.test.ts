// @vitest-environment node
//
// Live checks for write-offs, whole-bottle sales, comps and the losses read (migration 0176) through the real
// PostgREST, Auth and row-level security, with ordinary signed-in clients and the shipped adapters only.
// supabase/tests/0176_service_write_offs.sql covers every refusal and the corruption checks row by row; this file
// proves the wire: exact receipts, the 409 stale code, replay, concurrent calls, and what another account can see.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header).
// With no live variables the suite is skipped, and a skip is not a pass.
//
// CLEANUP: stock history is immutable, so the fixture's rows stay in the local stack under this run's own ids
// once the receipt commits (the helper checks for "retained"). The raised can_service flag is journaled and restored.
// ORDER: the 0176 down file refuses while those rows exist. Run db:test:rollback, and finish any change to 0176, first
// (docs/runbooks/local-migrate.md, "A migration that is not on main yet").
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { actorIdOf, ownerQuery, raiseGrantFlags, runLive, signIn, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createHistoryUndoRequest } from "@/domains/custody/bottle-history";
import { createServiceCommand } from "@/domains/custody/physical-command";
import { createDisposalCommand, createPourCompCommand, type DisposalInput } from "@/domains/custody/write-off";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { readBottleHistory } from "./bottle-history";
import { readPilotLosses } from "./losses-read";
import { commitPhysicalRequest } from "./physical-ledger";
import { readWindowLosses } from "./reconciliation/live-window-losses";
import { readReferencedEvents } from "./reconciliation/live-window-read-pages";
import { readStockRecord } from "./reconciliation/live-window-stock";

describe.skipIf(!runLive).sequential("write-offs, sales and comps against the live schema, RLS and Auth", () => {
  test("three bottles: a write-off and its undo, an open remainder, a sale, a comp and the losses that remain", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues;
      const session = await signIn(seeded, "a1Cost");
      const client = session as unknown as ReceivingDb;
      const actorUserId = seeded.actors.a1Cost.id;
      const scope = { actorId: actorIdOf(seeded, "a1Cost"), tenantId: business.toLowerCase(), venueId: a1.toLowerCase() };
      const range = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() };

      const receipt = await session.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1, p_operation_key: randomUUID(),
        p_command: { version: 1, kind: "receive", source_ref: "write-off live", approval_id: seeded.ids.catalog.approvalId,
          package_id: seeded.ids.catalog.packageId, package_count: "3" } });
      expect(receipt.error).toBeNull();
      markCommitted();
      const [lotId] = ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral((receipt.data as { receipt_id: string }).receipt_id)}`);

      const history = (bottleId: string) => readBottleHistory(client, actorUserId, scope, bottleId);
      const send = (action: "service" | "write_off" | "comp", command: { operationKey: string }) =>
        commitPhysicalRequest(client, { version: 1, actorUserId, scope, operationKey: command.operationKey, action, command });
      const dispose = async (bottleId: string, input: DisposalInput) => {
        const command = createDisposalCommand((await history(bottleId)).bottle, scope, input);
        return { command, receipt: await send("write_off", command) };
      };

      const materialize = () => session.rpc("pilot_materialize_bottles", { p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 1, lotId } });
      expect((await materialize()).error?.message).toBe("PHYSICAL_PERMISSION_DENIED");
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service"]);
      const made = await materialize();
      expect(made.error).toBeNull();
      const [first, second, third] = (made.data as { bottleIds: string[] }).bottleIds;

      // A sealed bottle breaks. The same request again returns the same receipt; a second request is stale.
      const before = (await history(first)).bottle;
      const broken = await dispose(first, { operationKey: randomUUID(), kind: "write_off", reason: "broken", note: null });
      expect(broken.receipt).toMatchObject({ replayed: false, postState: { status: "closed", remainingMl: 0 } });
      expect(await send("write_off", broken.command)).toEqual({ ...(broken.receipt as object), replayed: true });
      await expect(send("write_off", { ...broken.command, operationKey: randomUUID() })).rejects.toThrow("PHYSICAL_STALE_STATE");
      // The bottle was found intact: the shipped history undo puts it back sealed.
      const ended = await history(first);
      expect(ended.events.at(-1)).toMatchObject({ kind: "write_off" });
      const undo = createHistoryUndoRequest(ended, ended.events.at(-1)!.eventId, randomUUID(), true, actorUserId, scope, first);
      expect(await commitPhysicalRequest(client, undo)).toMatchObject({ postState: { status: "sealed", remainingMl: before.capturedCapacityMl } });

      // An opened bottle: one glass on the house, the rest corked.
      await send("service", createServiceCommand((await history(second)).bottle, scope, { operationKey: randomUUID(), kind: "open", preservationMethod: "none" }));
      await send("service", createServiceCommand((await history(second)).bottle, scope, { operationKey: randomUUID(), kind: "pour", amountMl: 100 }));
      const pour = (await history(second)).events.at(-1)!;
      const comp = () => createPourCompCommand(pour, scope, { operationKey: randomUUID(), reason: "guest", note: null });
      // Two people mark it at once: one comp is stored, the other is told so.
      const race = await Promise.allSettled([send("comp", comp()), send("comp", comp())]);
      expect(race.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(race.find((result) => result.status === "rejected")).toMatchObject({ reason: { message: "POUR_COMP_EXISTS" } });
      await dispose(second, { operationKey: randomUUID(), kind: "write_off", reason: "corked", note: "wet cardboard" });

      // A whole sealed bottle is sold in one step. It is a sale, so it is not a loss.
      expect((await dispose(third, { operationKey: randomUUID(), kind: "sell_bottle" })).receipt).toMatchObject({ postState: { status: "closed", remainingMl: 0 } });
      expect((await history(third)).events.at(-1)).toMatchObject({ kind: "pour" });

      const losses = await readPilotLosses(client, actorUserId, scope, range);
      const rest = before.capturedCapacityMl - 100;
      expect(losses.totals).toEqual([
        { kind: "comp", reason: "guest", entries: 1, wholeBottles: 0, amountMl: 100 },
        { kind: "write_off", reason: "corked", entries: 1, wholeBottles: 0, amountMl: rest },
      ]);
      expect(losses.entries.map((entry) => [entry.kind, entry.note, entry.amountMl])).toEqual([["write_off", "wet cardboard", rest], ["comp", null, 100]]);
      expect(losses.entries.every((entry) => entry.identity.packageId === seeded.ids.catalog.packageId.toLowerCase())).toBe(true);

      // The reconciliation window reads the same rows: both write-offs with their reasons, and the comp with its pour.
      const named = await readWindowLosses(client, scope, { openingAt: range.from, cutoff: range.to });
      expect(named.writeOffs.map((row) => row.reason_code).sort()).toEqual(["broken", "corked"]);
      expect(named.comps.map((row) => row.pour_event_id)).toEqual([pour.eventId]);
      const written = (await history(second)).events.at(-1)!;
      const [row] = await readReferencedEvents(client, scope, [written.eventId]);
      expect(named.writeOffs.find((item) => item.id === row.movement_id)?.reason_code).toBe("corked");

      // Today's stock with every later change taken back: three sealed bottles before the first write-off, one now.
      const [firstEnd] = await readReferencedEvents(client, scope, [ended.events.at(-1)!.eventId]);
      const start = new Date(Date.parse(firstEnd.occurred_at) - 1).toISOString();
      const stock = await readStockRecord(client, scope, start, [], []);
      const lot = { lotId, packageId: seeded.ids.catalog.packageId, packages: 3, homePlace: a1, receivedMicros: BigInt(0), recorded: true, reversedMicros: null };
      const heldAt = (time: number) => {
        const held = stock!(lot, BigInt(time) * BigInt(1000))!;
        return { sealed: [...held.sealed.values()].reduce((sum, count) => sum + count, 0), open: held.openBottles.size };
      };
      expect(heldAt(Date.parse(start))).toEqual({ sealed: 3, open: 0 });
      expect(heldAt(Date.parse(range.to))).toEqual({ sealed: 1, open: 0 });

      // Another account: no losses, no comp rows, and no write-off.
      const outsider = await signIn(seeded, "noGrant");
      await expect(readPilotLosses(outsider as unknown as ReceivingDb, seeded.actors.noGrant.id, scope, range)).rejects.toThrow("LOSSES_DENIED");
      expect((await outsider.from("pilot_pour_comps").select("id")).data).toEqual([]);
      const last = createDisposalCommand((await history(first)).bottle, scope, { operationKey: randomUUID(), kind: "sell_bottle" });
      await expect(commitPhysicalRequest(outsider as unknown as ReceivingDb, { version: 1, actorUserId, scope, operationKey: last.operationKey, action: "write_off", command: last }))
        .rejects.toThrow("PHYSICAL_PERMISSION_DENIED");
      // Nobody writes a comp row around the command.
      expect((await session.from("pilot_pour_comps").insert({ id: randomUUID() })).error?.code).toBe("42501");
    });
  }, 120_000);
});
