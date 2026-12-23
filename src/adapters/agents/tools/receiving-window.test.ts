import { describe, expect, it } from "vitest";
import { fakePostgrest, longHistory } from "@/adapters/pilot/postgrest-fake.test-helper";
import { context, fakePorts } from "@/domains/agents/tools/fixtures.test-helper";
import { createReadToolRegistry } from "@/domains/agents/tools";
import type { ReceivingRecentOutput } from "@/domains/agents/tools/receiving-recent";
import { createReceivingReadPort } from "./receiving-ports";

describe("the assistant's receipts over a long history", () => {
  it("answers for the last 30 days when the venue holds 6,000 lines, reading only that window", async () => {
    const asked = context({ maxRows: 50 });
    const rows = longHistory(6000, "2026-06-15T09:00:00.123456+00:00").map((row) => ({ ...row, owner_tenant_id: asked.place.businessId, venue_id: asked.place.venueId }));
    const { client, calls } = fakePostgrest({ pilot_receipt_history: rows });
    const receiving = createReceivingReadPort(client, () => new Date("2026-06-15T12:00:00.000Z"));
    const result = await createReadToolRegistry({ ...fakePorts().ports, receiving }).run(asked, "receiving_recent", {});
    const data = result.data as ReceivingRecentOutput;
    expect(data.receipts.length).toBeGreaterThan(0); expect(data.receipts.every((receipt) => receipt.receivedAt >= data.since)).toBe(true);
    expect(result.truncated).toBe(true);
    // Two reads of the window, each one page and the empty page that ends it.
    expect(calls).toHaveLength(4); expect(calls.every((call) => call.filters.includes(`received_at.gte.${data.since}`))).toBe(true);
  });
});
