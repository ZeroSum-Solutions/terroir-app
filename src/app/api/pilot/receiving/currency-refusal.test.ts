import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeScopeClient, fakeVenueGrant, FAKE_USER, FAKE_BUSINESS_A, FAKE_VENUE_A1 } from "@/test/fixtures/pilot-scope-client";
const create = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: create }));
import { POST as record } from "./route";
import { POST as costDraft } from "./cost-draft/route";
import { POST as correction } from "./correction/route";

/** STOCK_CURRENCY_MISMATCH (0185) on every route that records or prepares a delivery with a cost. A correction takes no cost. */
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cost = { costMinor: "12345", currency: "USD", basis: "per_package" };
const receipt = { operationKey: id(1), approvalId: id(2), packageId: id(3), packageCount: 6, packageVolumeMl: 750, sourceRef: "INV-42", expectedActorUserId: FAKE_USER };
const request = (path: string, body: unknown) => new Request(`http://localhost/api/pilot/receiving${path}?businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}`,
  { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const settings = (currency: string | null) => ({ version: 1, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1, settingsVersion: 1, timeZone: null, dayStartHour: null, currency, updatedAt: null, canEdit: false, recordedCurrencies: null });
function client(reading: { data: unknown; error: unknown } | "throws", grant: Record<string, unknown> = { enter_cost: true, view_cost: true, can_correct: true }) {
  const fake = fakeScopeClient({ grants: { data: [fakeVenueGrant(grant)], error: null } });
  fake.rpc.mockImplementation((async (name: string, args: unknown) => {
    fake.rpcCalls.push({ name, args });
    if (name !== "pilot_read_venue_settings") return { data: null, error: { code: "22023", message: "STOCK_CURRENCY_MISMATCH" } };
    if (reading === "throws") throw new Error("network"); return reading;
  }) as never);
  create.mockResolvedValue(fake); return fake;
}
const send = {
  record: () => record(request("", { ...receipt, cost, costRecord: { id: id(9), revision: 4 } })),
  prepare: () => costDraft(request("/cost-draft", { action: "prepare", id: id(9), expectedRevision: 1, submission: { ...receipt, cost } })),
};
const EUR = "Not saved: this venue records costs in EUR, and this cost is in another currency. Enter the cost in EUR, check the amount, then save again.";
const UNNAMED = "Not saved: this cost isn’t in the currency this venue uses. Look up the currency in the venue’s settings, enter the cost in it, then save again.";
beforeEach(() => vi.resetAllMocks());

describe.each(["record", "prepare"] as const)("a refused currency on %s", (step) => {
  it("is a definite no that names the venue's currency, and never the amount", async () => {
    const fake = client({ data: settings("EUR"), error: null }), response = await send[step]();
    expect(response.status).toBe(400); expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text(); expect(JSON.parse(text)).toEqual({ code: "stock_currency_mismatch", message: EUR }); expect(text).not.toMatch(/12345|123\.45|USD/);
    expect(fake.rpcCalls.map((call) => call.name)).toEqual([step === "record" ? "pilot_commit_prepared_receiving_cost" : "pilot_write_receiving_cost_draft", "pilot_read_venue_settings"]);
  });
  it.each([["the currency can't be read", "throws"], ["the currency was cleared meanwhile", { data: settings(null), error: null }], ["it now equals the one sent", { data: settings("USD"), error: null }],
  ] as const)("is still a definite no when %s", async (_name, reading) => {
    client(reading); const response = await send[step]();
    expect(response.status).toBe(400); expect(await response.json()).toEqual({ code: "stock_currency_mismatch", message: UNNAMED });
  });
  it("is never reached without access to costs", async () => {
    const fake = client({ data: settings("EUR"), error: null }, {}), response = await send[step]();
    expect(response.status).toBe(403); expect(await response.text()).not.toContain("EUR"); expect(fake.rpcCalls).toEqual([]);
  });
});
it.each([["a cost", { cost }], ["an empty cost", { cost: null }], ["a private cost", { costRecord: { id: id(9), revision: 4 } }]])("a correction with %s is refused before anything is written", async (_name, extra) => {
  const fake = client({ data: settings("EUR"), error: null }, { can_receive: true, can_correct: true, enter_cost: true, view_cost: true });
  const replacement = { approvalId: id(2), packageId: id(3), packageCount: 6, packageVolumeMl: 750, ...extra };
  const response = await correction(request("/correction", { mode: "replace", operationKey: id(1), expectedActorUserId: FAKE_USER, receiptId: id(4), reason: "Wrong quantity", sourceRef: "COR-1", replacement }));
  expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ message: "Check the correction details." }); expect(fake.rpcCalls).toEqual([]);
});
