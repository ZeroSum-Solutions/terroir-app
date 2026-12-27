// @vitest-environment node
//
// Live check for migration 0193 through the real PostgREST, Auth and row-level security, with an ordinary signed-in client.
// A person's reversal of a delivery that is sent again under the same key while the first call is still running must be answered
// with the first call's answer, never refused: the second call has to wait for the first before it looks at whether its key was
// used. supabase/tests/0193_correct_before_count.sql proves the answers in one rolled-back transaction; only two connections can
// show the wait. The first call is stopped at the venue row, which a third connection holds, with the retry sent behind it.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header). With no live variables
// the suite is skipped, and a skip is not a pass.
// CLEANUP: stock history is immutable, so the fixture's rows stay once the first receipt commits. The raised grant flags are
// journaled and restored. The hold writes nothing.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import {
  holdVenueRow, ownerQuery, raiseGrantFlags, runLive, signIn, venueHoldIsOn, withLedgerFixture,
} from "@/adapters/agents/context/live.test-helper";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

const ROUNDS = 3;
const HOLD_SECONDS = 3;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe.skipIf(!runLive).sequential("a reversal sent again while the first call runs, live", () => {
  test("the retry is answered with the first answer, whatever is recorded in between", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a, { a1 } = seeded.ids.venues, { catalog } = seeded.ids;
      const writer = await signIn(seeded, "a1Cost");
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service", "can_count"]);
      const send = (key: string, command: object) => writer.rpc("pilot_commit_receipt", { p_business_id: business, p_venue_id: a1, p_operation_key: key, p_command: command });
      const receiptState = (receiptId: string) => ownerQuery(`select count(*) from public.stock_movements r join public.stock_movements m on m.id = r.reverses_movement_id
        where m.receipt_id = ${sqlLiteral(receiptId)} and m.kind = 'receive'`)[0];

      for (let round = 0; round < ROUNDS; round++) {
        const received = await send(randomUUID(), { version: 1, kind: "receive", source_ref: "correct retry live", approval_id: catalog.approvalId, package_id: catalog.packageId, package_count: "3" });
        expect(received.error).toBeNull();
        markCommitted();
        const receiptId = (received.data as { receipt_id: string }).receipt_id;
        const key = randomUUID(), reverse = { version: 1, kind: "reverse", receipt_id: receiptId, source_ref: "correct retry live", reason: "delivered to the wrong place" };

        // The first call stops at the venue row; the retry is sent while it waits, and both end when the hold does.
        const tag = `hold_${randomUUID().replaceAll("-", "")}`, started = Date.now();
        const held = holdVenueRow(a1, HOLD_SECONDS, tag);
        held.catch(() => undefined);
        for (let waitedMs = 0; !venueHoldIsOn(tag); waitedMs += 150) {
          if (waitedMs > 20_000) throw new Error("the hold never took the venue row");
          await pause(150);
        }
        // A request is only sent once something waits for it, so each is started here and not by the Promise.all below.
        const first = Promise.resolve(send(key, reverse));
        await pause(500);
        const retry = Promise.resolve(send(key, reverse));
        const [firstAnswer, retryAnswer] = await Promise.all([first, retry]);
        expect(Date.now(), "both calls waited for the venue row").toBeGreaterThanOrEqual(started + HOLD_SECONDS * 1000);
        await held;
        expect(firstAnswer.error).toBeNull();
        expect(retryAnswer.error).toBeNull();
        expect(retryAnswer.data).toEqual(firstAnswer.data);
        // One reversal was recorded, not two.
        expect(receiptState(receiptId)).toBe("1");
      }
    });
  }, 300_000);
});
