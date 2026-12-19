// @vitest-environment node
//
// Live entity visibility and tenant isolation for the agent context: ONE
// signed-in actor holding grants in two venues of business A and in business
// B is offered real records of all five entity kinds from venue A1. Each must
// survive only while the context is operating in A1: dropped in A2 (same
// business, grant still active) and dropped in business B.
//
// ENVIRONMENT: runs only with RUN_PILOT_FRESH_LIVE_TESTS=1 AND the verified
// local fixture environment (FRESH_CANDIDATE_*, see ./live.test-helper.ts and
// src/test/fixtures/pilot-fresh.ts). scripts/local/candidate-env.sh strips
// those variables, so pass them explicitly. Without them the suite is skipped.
//
// ADMINISTRATIVE ACCESS: the shared fixture's administrative client only
// provisions and cleans up the synthetic Auth users; owner SQL only arranges
// synthetic rows (extra grants, capability flags) and reads back ids. Records
// are created through the real authenticated commands and every context is
// resolved with an ordinary signed-in client.
//
// The records come from ledger commands, which 0153's history triggers keep
// forever, so this suite uses its own fixture whose cleanup must answer
// `retained`. The command payloads follow the migrations (0153 receipt, 0155
// materialize, 0156 begin count) and have not yet been run against a stack.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { AGENT_ENTITY_KINDS, type AgentEntity } from "@/domains/agents/context";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { queryEntity } from "./entity-lookup";
import {
  contextOf, insertBusinessGrant, ownerQuery, ownerSql, resolveAs, runLive, signIn, venueGrantIdOf, withLedgerFixture,
} from "./live.test-helper";

describe.skipIf(!runLive).sequential("agent context entity visibility and tenant isolation (live)", () => {
  test("one actor across two venues and two businesses sees A1's records only while operating in A1", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const businessA = seeded.ids.businesses.a;
      const businessB = seeded.ids.businesses.b;
      const { a1, a2, b1 } = seeded.ids.venues;
      const actor = await signIn(seeded, "a1Cost");

      // Delivery: a receipt committed at A1 (a1Cost's venue grant has can_receive).
      const receipt = await actor.rpc("pilot_commit_receipt", {
        p_business_id: businessA, p_venue_id: a1, p_operation_key: randomUUID(),
        p_command: {
          version: 1, kind: "receive", source_ref: "agent context live", cost: null,
          approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: "1",
        },
      });
      expect(receipt.error).toBeNull();
      markCommitted();
      const receiptId = (receipt.data as { receipt_id: string }).receipt_id;

      // Bottle and count need can_service (0155 pilot_materialize_bottles) and
      // can_count (0156 pilot_begin_count) on the covering grant.
      ownerSql(`update public.scope_grants set can_service = true, can_count = true
        where id = ${sqlLiteral(venueGrantIdOf(seeded, "a1Cost", a1))};`);
      const [lotId] = ownerQuery(`select l.id from public.stock_lots l
        join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id
        where rl.receipt_id = ${sqlLiteral(receiptId)} order by l.id limit 1`);
      expect(lotId).toBeDefined();

      const bottles = await actor.rpc("pilot_materialize_bottles", {
        p_tenant_id: businessA, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 1, lotId },
      });
      expect(bottles.error).toBeNull();
      const [bottleId] = (bottles.data as { bottleIds: string[] }).bottleIds;
      expect(bottleId).toBeDefined();

      const count = await actor.rpc("pilot_begin_count", {
        p_tenant_id: businessA, p_venue_id: a1, p_operation_key: randomUUID(),
        p_command: { version: 1, bottleIds: [], lotIds: [lotId] },
      });
      expect(count.error).toBeNull();
      const sessionId = (count.data as { sessionId: string }).sessionId;

      // The same actor also operates in A2 and in business B, through grants
      // that stay active for every assertion below.
      insertBusinessGrant(seeded, { id: randomUUID(), actor: "a1Cost", businessId: businessA, role: "staff", grantedBy: "a1Cost" });
      insertBusinessGrant(seeded, { id: randomUUID(), actor: "a1Cost", businessId: businessB, role: "staff", grantedBy: "b1" });

      const entities: AgentEntity[] = [
        { kind: "bottle", id: bottleId },
        { kind: "wine", id: seeded.ids.catalog.wineId },
        { kind: "package", id: seeded.ids.catalog.packageId },
        { kind: "delivery", id: receiptId },
        { kind: "count", id: sessionId },
      ];
      expect(entities.map((entity) => entity.kind).sort()).toEqual([...AGENT_ENTITY_KINDS].sort());

      for (const entity of entities) {
        const hint = { route: "/pilot", entity };
        const here = contextOf(await resolveAs(actor, businessA, a1, hint));
        expect({ kind: entity.kind, entity: here.screen.entity })
          .toEqual({ kind: entity.kind, entity: { kind: entity.kind, id: entity.id.toLowerCase() } });

        const otherVenue = contextOf(await resolveAs(actor, businessA, a2, hint));
        expect(otherVenue.place.venueId).toBe(a2.toLowerCase());
        expect({ kind: entity.kind, entity: otherVenue.screen.entity }).toEqual({ kind: entity.kind, entity: undefined });

        const otherBusiness = contextOf(await resolveAs(actor, businessB, b1, hint));
        expect(otherBusiness.place.businessId).toBe(businessB.toLowerCase());
        expect({ kind: entity.kind, entity: otherBusiness.screen.entity }).toEqual({ kind: entity.kind, entity: undefined });
      }

      // Every kind's scoped query is valid against the real tables, and an id
      // the venue does not hold is dropped.
      for (const kind of AGENT_ENTITY_KINDS) {
        const unknown: AgentEntity = { kind, id: randomUUID() };
        const { data, error } = await queryEntity(actor, { businessId: businessA, venueId: a1 }, unknown);
        expect({ kind, error, data }).toEqual({ kind, error: null, data: [] });
        const context = contextOf(await resolveAs(actor, businessA, a1, { route: "/pilot", entity: unknown }));
        expect(context.screen.entity).toBeUndefined();
      }
    });
  }, 90_000);
});
