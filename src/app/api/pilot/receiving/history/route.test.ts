import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerCorrections, correctionNote, fakePostgrest, historyLine, longHistory, packageId, receiptId, reversedLine, VENUE } from "@/adapters/pilot/postgrest-fake.test-helper";
import { id } from "@/domains/custody/fixtures.test-helper";
import { encodeHistoryCursor, HISTORY_WINES_MAX, receiptHistoryPageSchema } from "@/domains/pilot/receiving/history-page";
import { GET as history } from "./route";
import { GET as exportHistory } from "../export/route";

const mocks = vi.hoisted(() => ({ create: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));
vi.mock("@/lib/pilot/scope-context", () => ({ NO_STORE: { "Cache-Control": "no-store" }, pilotJson: (message: string, status: number) => Response.json({ message }, { status }), resolvePilotScope: mocks.resolve }));

const cost = { id: id(500), owner_tenant_id: VENUE.businessId, venue_id: VENUE.venueId, receipt_id: receiptId(1), component_kind: "product", amount_minor: "1250", currency: "EUR", basis: "per_package", normalization_status: "normalized" };
const ask = (query = "") => history(new Request(`http://localhost/api/pilot/receiving/history${query}`));
const download = () => exportHistory(new Request("http://localhost/api/pilot/receiving/export"));
function serve(rows: Record<string, unknown>[], options: Parameters<typeof fakePostgrest>[1] = {}) {
  const db = fakePostgrest({ pilot_receipt_history: rows, stock_receipt_costs: [cost], scope_grants: grants }, options); mocks.create.mockResolvedValue(db.client); return db;
}
/** Real grant rows behind the real authority reads: one list of rights for each grant. The first covers the business, the second this venue. */
let grants: Record<string, unknown>[] = [];
const grant = (...held: string[][]) => { grants = held.map((rights, n) => ({ tenant_id: VENUE.businessId, tenant_kind: "business", scope_kind: n ? "venue" : "business_all", venue_id: n ? VENUE.venueId : null, revoked_at: null,
  ...Object.fromEntries(["can_view_catalog", "can_receive", "can_correct", "enter_cost", "view_cost"].map((right) => [right, rights.includes(right)])) })); };
beforeEach(() => { vi.clearAllMocks(); mocks.resolve.mockResolvedValue({ kind: "resolved", actorUserId: id(90), actorId: id(91), context: { ...VENUE, venueName: "Venue", role: "owner" } }); grant(); });

describe("receipt history route", () => {
  it("answers one contract-shaped page of a long history, with rights from grants rather than the owner role", async () => {
    serve(longHistory(6000)); const response = await ask(); expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store");
    const page = receiptHistoryPageSchema.parse(await response.json());
    expect(page.rows).toHaveLength(150); expect(page.nextCursor).not.toBeNull();
    expect(page.permissions).toEqual({ canReceive: false, canCorrect: false, canReplace: false });
    const older = receiptHistoryPageSchema.parse(await (await ask(`?cursor=${encodeURIComponent(page.nextCursor!)}`)).json());
    expect(older.rows[0].receiptId).toBe(receiptId(1950));
  });

  it("gives no cost, no cost field and no cost read to a person without the right", async () => {
    grant(["can_view_catalog", "can_receive", "can_correct"]); const { calls } = serve([historyLine(1, 1)]);
    expect(await (await ask()).text()).not.toMatch(/cost|1250|EUR/i); expect(calls.some((call) => call.table === "stock_receipt_costs")).toBe(false);
  });

  it("puts rights together only within one grant, for costs as the database does and for replacing", async () => {
    for (const split of [[["view_cost", "can_receive"], ["can_view_catalog", "can_correct"]], [["can_view_catalog", "can_correct"], ["view_cost", "can_receive"]]]) {
      grant(...split); const { calls } = serve([historyLine(1, 1)]); const page = await (await ask()).json();
      expect(page).not.toHaveProperty("costs"); expect(JSON.stringify(page)).not.toMatch(/cost/i); expect(calls.some((call) => call.table === "stock_receipt_costs")).toBe(false);
      expect(page.permissions).toEqual({ canReceive: true, canCorrect: true, canReplace: false });
    }
  });

  it("gives costs beside the rows to a person with the right, and keeps receipts usable when costs fail", async () => {
    grant(["can_view_catalog", "view_cost"]); serve([historyLine(1, 1)]);
    const page = await (await ask()).json();
    expect(page.costs).toEqual([{ receiptId: receiptId(1), cost: { costMinor: "1250", currency: "EUR", basis: "per_package" } }]);
    expect(JSON.stringify(page.rows)).not.toContain("cost");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    serve([historyLine(1, 1)], { fail: { table: "stock_receipt_costs", call: 1 } });
    const without = await ask(); expect(logged).toHaveBeenCalledOnce(); expect(JSON.stringify(logged.mock.calls)).not.toContain("down"); expect(without.status).toBe(200); expect(await without.json()).toMatchObject({ costs: null, rows: [{ receiptId: receiptId(1) }] });
    serve([historyLine(1, 1)], { fail: { table: "stock_receipt_costs", call: 1, answer: "nothing" } }); expect((await (await ask()).json()).costs).toBeNull(); logged.mockRestore();
  });

  it("says who corrected a receipt and why to everyone who can see it, beside the rows", async () => {
    grant(["can_view_catalog"]);
    const note = correctionNote(1, { replacedBy: receiptId(2), countedPackages: 6, countKept: true }), carried = { receiptId: receiptId(2), countedPackages: 6 };
    const rows = [reversedLine(1, 1), historyLine(2, 1, { corrects_receipt_id: receiptId(1) })]; serve(rows, { rpc: answerCorrections([note], [carried]) });
    const page = receiptHistoryPageSchema.parse(await (await ask()).json());
    expect(page.corrections).toEqual({ corrections: [note], carried: [carried] }); expect(JSON.stringify(page.rows)).not.toContain("Wrong number typed");
    const { rpcCalls } = serve([historyLine(1, 1)]); expect(await (await ask()).json()).not.toHaveProperty("corrections"); expect(rpcCalls).toEqual([]);
  });

  it("keeps receipts usable, and says so, when the corrections can't be read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {}); serve([reversedLine(1, 1)]);
    const response = await ask(); expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ corrections: null, rows: [{ receiptId: receiptId(1) }] });
    expect(logged).toHaveBeenCalledOnce(); expect(JSON.stringify(logged.mock.calls)).toContain("correction read failed"); logged.mockRestore();
  });

  it("asks for a shorter search when too many names look alike", async () => {
    serve(Array.from({ length: 30 }, (_, n) => historyLine(n + 1, 1, { identity_snapshot: { producer_name: "Més", wine_name: "Cabernet Sauvignon Réserve", vintage_kind: "unknown", vintage_year: null } })), { rowCap: 1 });
    const response = await ask(`?q=${encodeURIComponent("Mas Cabernet Sauvignon Reserve")}`);
    expect(response.status).toBe(400); expect(await response.json()).toEqual({ message: "That search is too long. Shorten it." });
  });

  it("checks access again before it says there are no receipts, and only then", async () => {
    const found = await mocks.resolve(); mocks.resolve.mockClear(); serve([]);
    const empty = await ask(); expect(empty.status).toBe(200); expect((await empty.json()).rows).toEqual([]); expect(mocks.resolve).toHaveBeenCalledTimes(2);
    mocks.resolve.mockResolvedValueOnce(found).mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "ended" }, { status: 403 }) }); expect((await ask()).status).toBe(403);
    for (const other of [{ ...found, actorId: id(92) }, { ...found, context: { ...found.context, venueId: id(77) } }]) { mocks.resolve.mockResolvedValueOnce(found).mockResolvedValueOnce(other); expect((await ask()).status).toBe(403); }
    mocks.resolve.mockClear(); serve([historyLine(1, 1)]); expect((await ask()).status).toBe(200); expect(mocks.resolve).toHaveBeenCalledTimes(1);
  });

  it("refuses another venue's page address and an unreadable request before reading anything", async () => {
    const { calls } = serve([historyLine(1, 1)]);
    const foreign = encodeHistoryCursor({ ...VENUE, venueId: id(77) }, { receivedAt: "2026-10-11T00:00:00+00:00", receiptId: receiptId(1) });
    for (const query of [`?cursor=${encodeURIComponent(foreign)}`, "?cursor=nonsense", "?receiptId=1", "?from=yesterday", "?q=a&q=b"]) {
      const response = await ask(query); expect(response.status).toBe(400); expect((await response.json()).message).toMatch(/\.$/);
    }
    expect(calls).toEqual([]);
  });

  it("gives only this venue's receipts of the wines asked for, also when another venue has the same wine", async () => {
    serve([historyLine(1, 7), historyLine(2, 8), historyLine(3, 7, { venue_id: id(77) }), historyLine(4, 7, { owner_tenant_id: id(78) })]);
    const page = receiptHistoryPageSchema.parse(await (await ask(`?packageIds=${packageId(7)},${packageId(9)}`)).json());
    expect(page.rows.map((row) => [row.receiptId, row.packageId, row.venueId])).toEqual([[receiptId(1), packageId(7), VENUE.venueId]]); expect(page.nextCursor).toBeNull();
  });
  it("refuses a broken, repeated or oversized list of wines before reading anything", async () => {
    const { calls } = serve([historyLine(1, 1)]), tooMany = Array.from({ length: HISTORY_WINES_MAX + 1 }, (_, n) => packageId(n)).join(",");
    for (const list of ["", "1", `${packageId(1)},`, `${packageId(1)},${packageId(1)}`, `${packageId(1)}&packageIds=${packageId(2)}`, tooMany]) {
      const response = await ask(`?packageIds=${list}`); expect(response.status, list).toBe(400); expect((await response.json()).message).toMatch(/\.$/);
    }
    expect(calls).toEqual([]);
  });

  it("says the history is unavailable when a read fails", async () => {
    serve(longHistory(30), { fail: { table: "pilot_receipt_history", call: 2 } }); expect((await ask()).status).toBe(503);
  });
});

describe("receipt export route", () => {
  it("sends all 6,000 lines, protected from formulas and without costs", async () => {
    grant(["can_view_catalog", "view_cost"]); serve([...longHistory(5999), historyLine(9000, 1, { source_ref: "=unsafe", received_at: "2020-01-01T00:00:00+00:00" })]);
    const response = await download(); expect(response.headers.get("Content-Type")).toContain("text/csv"); expect(response.headers.get("Cache-Control")).toBe("no-store");
    const lines = (await response.text()).trimEnd().split("\r\n");
    expect(lines).toHaveLength(6001); expect(new Set(lines).size).toBe(6001); expect(lines.at(-1)).toContain("'=unsafe"); expect(lines.join()).not.toContain("cost");
  });
  it("gives the note, who, and what became of the count, protected from formulas", async () => {
    const rpc = answerCorrections([correctionNote(1, { reason: "=note", replacedBy: receiptId(2), countedPackages: 0, countKept: true }), correctionNote(3, { email: "owner@example.test" })], [{ receiptId: receiptId(2), countedPackages: 0 }]);
    serve([reversedLine(1, 1), historyLine(2, 1, { corrects_receipt_id: receiptId(1) }), reversedLine(3, 1), historyLine(4, 1)], { rpc });
    const [header, ...lines] = (await (await download()).text()).trimEnd().split("\r\n").map((line) => line.split(","));
    expect(header.slice(-5)).toEqual(["correction_reason", "corrected_by", "counted_before_correction", "count_kept", "count_carried_over"]);
    const tail = (n: number) => lines.find((line) => line[0].includes(receiptId(n)))!.slice(-5).map((value) => value.replaceAll('"', ""));
    expect(tail(1)).toEqual(["'=note", "receiver", "0", "true", ""]); expect(tail(2)).toEqual(["", "", "", "", "0"]);
    expect(tail(3)).toEqual(["Wrong number typed", "owner@example.test", "", "", ""]); expect(tail(4)).toEqual(["", "", "", "", ""]);
  });
  it("sends no file when the corrections can't be read", async () => {
    serve([reversedLine(1, 1)]); const response = await download(); expect(response.status).toBe(503); expect(response.headers.get("Content-Disposition")).toBeNull();
  });
  it("fails clearly, with no file, when a later page can't be read", async () => {
    serve(longHistory(3000), { fail: { table: "pilot_receipt_history", call: 3 } });
    const response = await download(); expect(response.status).toBe(503); expect(response.headers.get("Content-Disposition")).toBeNull();
    serve(longHistory(6000), { fail: { table: "pilot_receipt_history", call: 2, answer: "nothing" } });
    const cut = await download(); expect(cut.status).toBe(503); expect(cut.headers.get("Content-Disposition")).toBeNull();
  });
  it("sends no file when the right is removed on the way, even if it is back a moment later", async () => {
    const refused = () => ({ kind: "response", response: Response.json({}, { status: 403 }) });
    for (const [rows, call] of [[longHistory(6000), 2], [longHistory(6000), 7]] as const) {
      serve(rows, { fail: { table: "pilot_receipt_history", call, answer: "hidden" } });
      const cut = await download(); expect(cut.status).toBe(503); expect(cut.headers.get("Content-Disposition")).toBeNull();
    }
    const allowed = await mocks.resolve(); serve(longHistory(30), { fail: { table: "pilot_receipt_history", call: 1, answer: "hidden" } });
    mocks.resolve.mockResolvedValueOnce(allowed).mockResolvedValueOnce(refused());
    const none = await download(); expect(none.status).toBe(403); expect(none.headers.get("Content-Disposition")).toBeNull();
    serve(longHistory(30)); mocks.resolve.mockResolvedValueOnce(allowed).mockResolvedValueOnce({ ...allowed, context: { ...allowed.context, venueId: id(77) } });
    expect((await download()).status).toBe(403);
    serve([]); const empty = await download(); expect(empty.status).toBe(200); expect((await empty.text()).trimEnd().split("\r\n")).toHaveLength(1);
  });
  it("reads nothing for a person who is refused", async () => {
    const { calls } = serve([historyLine(1, 1)]); mocks.resolve.mockResolvedValue({ kind: "response", response: Response.json({}, { status: 403 }) });
    expect((await download()).status).toBe(403); expect((await ask()).status).toBe(403); expect(calls).toEqual([]);
  });
});
