// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, LOT, VENUE, WINE_IDENTITY, countProposalView, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { countProposalViewSchema, type CountProposalView } from "@/domains/agents";

const noteFailure = vi.hoisted(() => vi.fn());
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure }));
import { withCountIdentities } from "./count-identities";

const scope = { businessId: BUSINESS, venueId: VENUE };
const id = (n: number) => `90000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const lot = (lotId: string, vintageYear: number, venueId = VENUE) => ({
  id: lotId, owner_tenant_id: BUSINESS, origin_disposition_id: id(1),
  disposition: { id: id(1), owner_tenant_id: BUSINESS, receipt_line_id: id(2), line: { id: id(2), owner_tenant_id: BUSINESS, venue_id: venueId,
    identity_snapshot: { wine_id: id(3), package_id: id(4), producer_name: "Sample Estate", wine_name: "Sample Reserve", vintage_kind: "year", vintage_year: vintageYear, volume_ml: 750 } } },
});
const view = () => countProposalView() as CountProposalView;
const asked: unknown[] = [];
function client(answer: { data: unknown; error: unknown }) {
  const query = { select: () => query, eq: () => query, in: async (_column: string, ids: unknown) => { asked.push(ids); return answer; } };
  return { from: () => query } as unknown as SupabaseClient;
}

beforeEach(() => { asked.length = 0; noteFailure.mockClear(); });

describe("the wine of each counted item", () => {
  it("tells two vintages of one wine apart and keeps the frozen amounts", async () => {
    const [bottle, sealed] = view().items;
    const two = { ...view(), items: [bottle, { ...sealed, lotId: id(9) }] } as CountProposalView;
    const read = await withCountIdentities(client({ data: [lot(LOT, 2019), lot(id(9), 2020)], error: null }), scope, two);
    expect(countProposalViewSchema.parse(read).items).toEqual([
      { ...bottle, identity: WINE_IDENTITY }, { ...sealed, lotId: id(9), identity: { ...WINE_IDENTITY, vintageYear: 2020 } },
    ]);
    expect(asked).toEqual([[LOT, id(9)]]);
    expect(noteFailure).not.toHaveBeenCalled();
  });

  it.each([
    ["the read fails", { data: null, error: { message: "down" } }],
    ["a lot is missing", { data: [], error: null }],
    ["a lot is from another venue", { data: [lot(LOT, 2019, id(7))], error: null }],
  ])("gives no wine at all, and notes why, when %s", async (_name, answer) => {
    expect(await withCountIdentities(client(answer), scope, view())).toEqual(view());
    expect(noteFailure).toHaveBeenCalledTimes(1);
  });

  it("asks nothing for a receipt", async () => {
    expect(await withCountIdentities(client({ data: [], error: null }), scope, proposalView())).toEqual(proposalView());
    expect(asked).toEqual([]);
  });
});
