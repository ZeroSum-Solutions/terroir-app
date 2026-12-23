// @vitest-environment node
//
// Live proof of the agent read-tool ports on the local synthetic stack: the
// reads the four tools make, over an ordinary signed-in client, against the
// real views and their row-level security.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over RUN_PILOT_FRESH_LIVE_TESTS=1,
// FRESH_CANDIDATE_* and its verification marker (see src/adapters/agents/context/live.test-helper.ts). Live
// variables handed over any other way fail the file at load; with none the suite
// is skipped, and a skip is not a pass.
//
// ADMINISTRATIVE ACCESS: the fixture's administrative client only provisions and
// cleans up the synthetic Auth users. Owner SQL only arranges synthetic rows
// (capability flags, switching one synthetic place off and on again, both
// recorded in the undo journal first) and reads back ids. Records come from the real authenticated commands, and every port
// read runs on a signed-in client: never an administrative one.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import type { ToolScope } from "@/domains/agents/tools";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import {
  actorIdOf, ownerQuery, raiseGrantFlags, runLive, signIn, switchPlaceOff, withLedgerFixture,
} from "../context/live.test-helper";
import { createAgentToolPorts } from "./index";

/** 2^53 + 1: a JavaScript number would round it, so only a text cast keeps it exact. */
const PAST_DOUBLE = "9007199254740993";

describe.skipIf(!runLive).sequential("agent read-tool ports (live)", () => {
  test("cost, catalog, stock, unseen-bottle and grant reads hold against the real views", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a;
      const { a1 } = seeded.ids.venues;
      const costly = await signIn(seeded, "a1Cost");
      const scopeFor = (name: "a1Cost" | "a1" | "noGrant", actorUserId: string): ToolScope => ({
        businessId: business, venueId: a1, actorId: name === "noGrant" ? randomUUID() : actorIdOf(seeded, name), actorUserId,
      });
      const costScope = scopeFor("a1Cost", seeded.actors.a1Cost.id);

      // A receipt with a cost past the double range, through the real command.
      const receipt = await costly.rpc("pilot_commit_receipt", {
        p_business_id: business, p_venue_id: a1, p_operation_key: randomUUID(),
        p_command: {
          version: 1, kind: "receive", source_ref: "agent tools live", cost: { cost_minor: PAST_DOUBLE, currency: "USD" },
          approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: "2",
        },
      });
      expect(receipt.error).toBeNull();
      markCommitted();
      const receiptId = (receipt.data as { receipt_id: string }).receipt_id;

      // Cost: the bigint arrives as exact text, with an exact count, for a caller with the cost grant.
      const ports = () => createAgentToolPorts(costly as unknown as ReceivingDb);
      const costs = await ports().costs.readCosts(costScope, [receiptId.toUpperCase()], 5);
      expect(costs.truncated).toBe(false);
      expect(costs.completeReceiptIds).toEqual([receiptId.toLowerCase()]);
      expect(costs.rows.map((row) => [row.amountMinor, row.currency])).toContainEqual([PAST_DOUBLE, "USD"]);
      // The limit is honoured: with room for no row, the one row past it is read and reported as a cut.
      const one = await ports().costs.readCosts(costScope, [receiptId], 0);
      expect(one.rows).toEqual([]);
      expect(one.truncated).toBe(true);

      // Row-level security: the receiving operator without the cost grant reads no cost rows at all.
      const plain = await signIn(seeded, "a1");
      const hidden = await createAgentToolPorts(plain as unknown as ReceivingDb).costs
        .readCosts(scopeFor("a1", seeded.actors.a1.id), [receiptId], 5);
      expect(hidden.rows).toEqual([]);

      // Catalog: the approved wine is found with an exact count; an unknown wine is not.
      const wine = await ports().catalog.readWine(costScope, seeded.ids.catalog.wineId, 5);
      expect(wine.truncated).toBe(false);
      expect(wine.rows.map((row) => row.approvalId)).toContain(seeded.ids.catalog.approvalId.toLowerCase());
      expect((await ports().catalog.readWine(costScope, randomUUID(), 5)).rows).toEqual([]);

      // Stock: materialize one bottle (needs can_service), then read the venue as the tools do.
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service"]);
      const [lotId] = ownerQuery(`select l.id from public.stock_lots l
        join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
        join public.receipt_lines rl on rl.id = d.receipt_line_id
        where rl.receipt_id = ${sqlLiteral(receiptId)} order by l.id limit 1`);
      const made = await costly.rpc("pilot_materialize_bottles", {
        p_tenant_id: business, p_venue_id: a1, p_operation_key: randomUUID(), p_command: { version: 1, lotId },
      });
      expect(made.error).toBeNull();
      // The stock summary (0174) answers a lot's sealed bottles at one place with one row, carrying the lowest
      // of their ids. The command lists ids in bottle order, so the first of its two is that id only by chance.
      const madeIds = (made.data as { bottleIds: string[] }).bottleIds.map((id) => id.toLowerCase()).sort();
      expect(madeIds).toHaveLength(2);
      const [bottleId] = madeIds;

      const stock = await ports().stock.readStock(costScope);
      const held = stock.bottles.filter((row) => row.lotId === lotId.toLowerCase());
      expect(held.map((row) => [row.bottleId, row.status])).toEqual([[bottleId, "sealed"]]);
      const place = held[0].locationId;
      expect(stock.lots.every((row) => row.businessId === business.toLowerCase() && row.venueId === a1.toLowerCase())).toBe(true);

      // Receipt history, bottle history and the package read, as the tools make them.
      const lines = await ports().receiving.readReceiptLines(costScope);
      expect(lines.rows.filter((row) => row.receiptId === receiptId.toLowerCase()).map((row) => row.packageCount)).toEqual([2]);
      const record = await ports().bottles.readBottle(costScope, bottleId.toUpperCase());
      expect(record).toMatchObject({ bottleId, retired: false, place: { locationId: place } });
      expect(await ports().bottles.readBottle(costScope, randomUUID())).toBeNull();
      const approvals = await ports().catalog.readPackage(costScope, seeded.ids.catalog.packageId);
      expect(approvals.map((row) => row.approvalId)).toContain(seeded.ids.catalog.approvalId.toLowerCase());

      // The unseen-bottle count: none outside the seen place, at least one once that place is excluded from nothing.
      const wineFilter = { wineId: seeded.ids.catalog.wineId };
      expect(await ports().stock.countUnseenBottles(costScope, wineFilter, [place.toUpperCase()])).toEqual({ count: 0 });
      expect((await ports().stock.countUnseenBottles(costScope, wineFilter, [])).count).toBeGreaterThanOrEqual(1);
      expect(await ports().stock.countUnseenBottles(costScope, { wineId: randomUUID() }, [])).toEqual({ count: 0 });

      // A place switched off drops out of the stock views, and the unseen count still counts its bottle.
      const switchBack = switchPlaceOff(seeded, place);
      const dark = await ports().stock.readStock(costScope);
      expect(dark.bottles.some((row) => row.lotId === lotId.toLowerCase())).toBe(false);
      expect(dark.lots.some((row) => row.locationId === place)).toBe(false);
      expect((await ports().stock.countUnseenBottles(costScope, wineFilter, [])).count).toBeGreaterThanOrEqual(1);
      switchBack();

      // A signed-in person with no grant sees nothing of this venue through any port.
      const outsider = await signIn(seeded, "noGrant");
      const theirs = createAgentToolPorts(outsider as unknown as ReceivingDb);
      const outsiderScope = scopeFor("noGrant", seeded.actors.noGrant.id);
      const outsiderStock = await theirs.stock.readStock(outsiderScope);
      expect({ lots: outsiderStock.lots, bottles: outsiderStock.bottles }).toEqual({ lots: [], bottles: [] });
      expect((await theirs.receiving.readReceiptLines(outsiderScope)).rows).toEqual([]);
      expect(await theirs.bottles.readBottle(outsiderScope, bottleId)).toBeNull();
      expect(await theirs.stock.countUnseenBottles(outsiderScope, {}, [])).toEqual({ count: 0 });
      expect((await theirs.costs.readCosts(outsiderScope, [receiptId], 5)).rows).toEqual([]);
      expect((await theirs.catalog.readWine(outsiderScope, seeded.ids.catalog.wineId, 5)).rows).toEqual([]);
    });
  }, 120_000);
});
