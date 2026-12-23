// @vitest-environment node
//
// Live checks for the operation lookup (migration 0190) through the real PostgREST, Auth and row-level security, with
// ordinary signed-in clients and the shipped adapters. supabase/tests/0190_operation_lookup.sql covers every kind and
// right row by row; this file proves the wire: the answer before, after and during a write, the digest computed from
// the command that was sent, and what another person or a person without the right gets.
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`. CLEANUP: stock history is immutable, so its rows stay
// under this run's own ids; the raised flags and the extra grant are journaled and taken back.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import {
  actorIdOf, insertBusinessGrant, ownerQuery, raiseGrantFlags, revokeGrant, runLive, signIn, venueGrantIdOf, withLedgerFixture,
} from "@/adapters/agents/context/live.test-helper";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createHistoryUndoRequest } from "@/domains/custody/bottle-history";
import type { OperationAnswer } from "@/domains/custody/operation-lookup";
import { createServiceCommand, type ServiceCommandInput } from "@/domains/custody/physical-command";
import { createDisposalCommand } from "@/domains/custody/write-off";
import { hashCanonicalPayload, type CanonicalJson } from "@/domains/pilot/receiving/canonical-json";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { readBottleHistory } from "./bottle-history";
import { readPilotOperation } from "./operation-lookup";
import { commitPhysicalRequest } from "./physical-ledger";

const ROUNDS = 8;
const NOT_YET = { version: 1, status: "not_recorded_yet" };

describe.skipIf(!runLive).sequential("the operation lookup against the live schema, RLS and Auth", () => {
  test("answers for the caller's own entries only, before, during and after each write", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a.toLowerCase(), a1 = seeded.ids.venues.a1.toLowerCase();
      const session = await signIn(seeded, "a1Cost"), second = await signIn(seeded, "a1Cost"), colleague = await signIn(seeded, "a1");
      const db = (client: typeof session) => client as unknown as ReceivingDb;
      const scope = { actorId: actorIdOf(seeded, "a1Cost"), tenantId: business, venueId: a1 };
      const theirs = { ...scope, actorId: actorIdOf(seeded, "a1") };
      const ask = (key: string, client = session) => readPilotOperation(db(client), scope, key);
      /** The row as the table's owner sees it, in the shape of an answer. */
      const stored = (key: string): OperationAnswer[] => ownerQuery(`select jsonb_build_object('version', 1, 'status', 'recorded', 'kind', kind,
        'recordedAt', to_char(committed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'payloadSha256', encode(payload_sha256, 'hex'))
        from public.stock_operations where owner_tenant_id = ${sqlLiteral(business)} and operation_key = ${sqlLiteral(key)}`).map(row => JSON.parse(row));
      const digest = (command: unknown, who = scope) => hashCanonicalPayload([1, who.tenantId, who.venueId, who.actorId, command as CanonicalJson]);

      const sent: string[] = [];
      /** Asks before and after one write: first "not recorded yet", then this kind, this command's digest and the row's own time. */
      const record = async <T>(kind: string, key: string, command: unknown, write: () => Promise<T>): Promise<T> => {
        expect(await ask(key)).toEqual(NOT_YET);
        const result = await write();
        const answer = await ask(key);
        expect(answer).toMatchObject({ status: "recorded", kind, payloadSha256: digest(command) });
        expect([answer]).toEqual(stored(key));
        sent.push(key);
        return result;
      };
      const rpc = async (client: typeof session, name: string, tenant: "p_business_id" | "p_tenant_id", key: string, command: unknown) => {
        const { data, error } = await client.rpc(name, { [tenant]: business, p_venue_id: a1, p_operation_key: key, p_command: command });
        expect(error).toBeNull();
        return data;
      };
      const delivery = (count: string) => ({ version: 1, kind: "receive", source_ref: "operation lookup live", approval_id: seeded.ids.catalog.approvalId.toLowerCase(),
        package_id: seeded.ids.catalog.packageId.toLowerCase(), package_count: count, cost: null });

      // A delivery, then its bottles.
      const received = randomUUID(), two = delivery("2");
      const receipt = await record("receive", received, two, async () => {
        const data = await rpc(session, "pilot_commit_receipt", "p_business_id", received, two);
        markCommitted();
        return data;
      }) as { receipt_id: string };
      const [lotId] = ownerQuery(`select l.id from public.stock_lots l join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id where rl.receipt_id = ${sqlLiteral(receipt.receipt_id)}`);
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service", "can_count"]);
      raiseGrantFlags(seeded, "a1", a1, ["can_service", "can_count"]);
      const setUp = randomUUID(), lot = { version: 1, lotId };
      const { bottleIds: [first, other] } = await record("physical_materialize", setUp, lot,
        () => rpc(session, "pilot_materialize_bottles", "p_tenant_id", setUp, lot)) as { bottleIds: string[] };

      const actorUserId = seeded.actors.a1Cost.id;
      const history = (id: string) => readBottleHistory(db(session), actorUserId, scope, id);
      const commit = (action: "service" | "write_off", command: { operationKey: string }) =>
        commitPhysicalRequest(db(session), { version: 1, actorUserId, scope, operationKey: command.operationKey, action, command });
      const service = async (id: string, input: ServiceCommandInput) => createServiceCommand((await history(id)).bottle, scope, input);

      // An open and a pour.
      const open = await service(first, { operationKey: randomUUID(), kind: "open", preservationMethod: "none" });
      await record("physical_service", open.operationKey, open, () => commit("service", open));
      const pour = await service(first, { operationKey: randomUUID(), kind: "pour", amountMl: 100 });
      await record("physical_service", pour.operationKey, pour, () => commit("service", pour));

      // A write-off and its undo.
      const broken = createDisposalCommand((await history(other)).bottle, scope, { operationKey: randomUUID(), kind: "write_off", reason: "broken", note: null });
      await record("bottle_disposal", broken.operationKey, broken, () => commit("write_off", broken));
      const ended = await history(other);
      const undo = createHistoryUndoRequest(ended, ended.events.at(-1)!.eventId, randomUUID(), true, actorUserId, scope, other);
      await record("bottle_disposal", undo.operationKey, undo.command, () => commitPhysicalRequest(db(session), undo));

      // A count: its start and its result.
      const begun = randomUUID(), selection = { version: 2, bottleIds: [first], lotLocations: [] };
      const { sessionId, bottles: [b] } = await record("count_session", begun, selection,
        () => rpc(session, "pilot_begin_count", "p_tenant_id", begun, selection)) as { sessionId: string; bottles: Record<string, unknown>[] };
      const counted = randomUUID(), count = { version: 2, operationKey: counted, ...scope, kind: "physical_count", sessionId, sealedEntries: [],
        entries: [{ bottleId: b.bottleId, lotId: b.lotId, wineId: b.wineId, capturedCapacityMl: b.capturedCapacityMl, expectedVersion: b.stateVersion,
          expectedRemainingMl: b.remainingMl, expectedStatus: b.status, targetRemainingMl: 200, note: null }] };
      await record("physical_count", counted, count, () => rpc(session, "pilot_commit_count", "p_tenant_id", counted, count));
      expect(sent).toHaveLength(8);

      // A pour from an old state of the bottle is refused, so its key is not recorded.
      const stale = { ...pour, operationKey: randomUUID() };
      await expect(commit("service", stale)).rejects.toThrow("PHYSICAL_STALE_STATE");
      expect(await ask(stale.operationKey)).toEqual(NOT_YET);
      expect(stored(stale.operationKey)).toEqual([]);

      // A colleague with the same rights at the same venue sees their own delivery and none of these, and the other way round.
      const own = randomUUID(), one = delivery("1");
      await rpc(colleague, "pilot_commit_receipt", "p_business_id", own, one);
      expect(await readPilotOperation(db(colleague), theirs, own)).toMatchObject({ status: "recorded", kind: "receive", payloadSha256: digest(one, theirs) });
      expect(await ask(own)).toEqual(NOT_YET);
      for (const key of sent) expect(await readPilotOperation(db(colleague), theirs, key)).toEqual(NOT_YET);

      // Asked over a second connection while the pour is on its way: either answer, never an error, and "recorded" only with the row there.
      const during: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const glass = await service(first, { operationKey: randomUUID(), kind: "pour", amountMl: 10 });
        const lookups = async () => {
          const seen: string[] = [];
          for (let turn = 0; turn < 4; turn += 1) {
            const answer = await ask(glass.operationKey, second);
            // The owner's read blocks this process, so nothing else happens between the answer and the check.
            if (answer.status === "recorded") expect([answer]).toEqual(stored(glass.operationKey));
            else expect(answer).toEqual(NOT_YET);
            seen.push(answer.status === "recorded" ? "R" : "n");
          }
          // Once recorded, always recorded.
          expect(seen.join("")).toMatch(/^n*R*$/);
          return seen.join("");
        };
        const write = async () => {
          await commit("service", glass);
          expect(await ask(glass.operationKey)).toMatchObject({ status: "recorded", kind: "physical_service", payloadSha256: digest(glass) });
        };
        const [seen] = round % 2 ? await Promise.all([lookups(), write()]) : (await Promise.all([write(), lookups()])).toReversed();
        during.push(String(seen));
      }
      console.log(`lookups beside the write (n not yet, R recorded): ${during.join(" ")}`);

      // The rights are withdrawn. The person still sees the venue and its bottles, and every key reads "not recorded yet" again.
      insertBusinessGrant(seeded, { actor: "a1Cost", businessId: business, role: "staff", grantedBy: "a1Cost" });
      expect((await ask(received)).status).toBe("recorded");
      revokeGrant(seeded, venueGrantIdOf(seeded, "a1Cost", a1), "a1Cost");
      expect((await history(first)).bottle.bottleId).toBe(first);
      for (const key of sent) {
        expect(await ask(key)).toEqual(NOT_YET);
        expect(stored(key)).toHaveLength(1);
      }
    });
  }, 120_000);
});
