import { describe, expect, it } from "vitest";
import { answerCorrections, correctionNote, fakePostgrest, receiptId, VENUE } from "./postgrest-fake.test-helper";
import { readReceiptCorrections } from "./receipt-corrections";

const taken = (n: number) => ({ receiptId: receiptId(n), reversed: true, correctsReceiptId: null });
const plain = (n: number) => ({ receiptId: receiptId(n), reversed: false, correctsReceiptId: null });
const right = (n: number, replaced: number) => ({ receiptId: receiptId(n), reversed: false, correctsReceiptId: receiptId(replaced) });

describe("receipt corrections", () => {
  it("asks only about corrected receipts and the ones that replaced them, each once", async () => {
    const note = correctionNote(1, { replacedBy: receiptId(2), countedPackages: 6, countKept: true }), carried = { receiptId: receiptId(2), countedPackages: 6 };
    const { client, rpcCalls } = fakePostgrest({}, { rpc: answerCorrections([note], [carried]) });
    expect(await readReceiptCorrections(client, VENUE, [taken(1), taken(1), right(2, 1), plain(3)])).toEqual({ corrections: [note], carried: [carried] });
    expect(rpcCalls).toEqual([{ name: "pilot_receipt_corrections", args: { p_business_id: VENUE.businessId, p_venue_id: VENUE.venueId, p_receipt_ids: [receiptId(1), receiptId(2)] } }]);
  });

  it("makes no call when nothing was corrected", async () => {
    const { client, rpcCalls } = fakePostgrest({});
    expect(await readReceiptCorrections(client, VENUE, [plain(1)])).toEqual({ corrections: [], carried: [] }); expect(rpcCalls).toEqual([]);
  });

  it("asks for many receipts in calls the database accepts", async () => {
    const all = Array.from({ length: 2001 }, (_, n) => n + 1);
    const { client, rpcCalls } = fakePostgrest({}, { rpc: answerCorrections(all.map((n) => correctionNote(n))) });
    expect((await readReceiptCorrections(client, VENUE, all.map(taken))).corrections).toHaveLength(2001);
    expect(rpcCalls.map((call) => (call.args.p_receipt_ids as string[]).length)).toEqual([1000, 1000, 1]);
  });

  it("fails rather than leave a note out, or take one from somewhere else", async () => {
    const other = receiptId(77);
    for (const [why, rpc] of [
      ["the function is missing", undefined],
      ["the reversed receipt has no note", answerCorrections([])],
      ["another venue answers", answerCorrections([correctionNote(1)], [], { venueId: other })],
      ["another receipt answers", answerCorrections([], [], { corrections: [correctionNote(1), correctionNote(9)] })],
      ["the same receipt answers twice", answerCorrections([correctionNote(1), correctionNote(1)])],
      ["a role is unknown", answerCorrections([correctionNote(1, { role: "wizard" })])],
      ["there is no body", () => null],
    ] as const) await expect(readReceiptCorrections(fakePostgrest({}, { rpc }).client, VENUE, [taken(1)]), why).rejects.toThrow();
  });

  it("fails when a receipt read as standing turns out to be corrected since", async () => {
    const { client } = fakePostgrest({}, { rpc: answerCorrections([correctionNote(1), correctionNote(2)]) });
    await expect(readReceiptCorrections(client, VENUE, [taken(1), right(2, 1)])).rejects.toThrow("receipt_corrections_incomplete");
  });
});
