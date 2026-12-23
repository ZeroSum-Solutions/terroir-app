import { beforeEach, describe, expect, it } from "vitest";
import { id } from "@/domains/custody/fixtures.test-helper";
import { readCorrectionState, saveCorrectionState, beginCorrectionOperation, advanceCorrectionOutcome, clearCorrectionOperation, type CorrectionState } from "./correction-recovery";
import { matchingCorrection, receiptHistoryCsv, type ReceiptHistoryRow } from "./history";
import { readReceivingDraft, saveReceivingDraft } from "./review-draft";
const scope = { actorUserId: id(90), businessId: id(1), venueId: id(2) };
export const historyRow: ReceiptHistoryRow = { receiptId: id(20), businessId: scope.businessId, venueId: scope.venueId, packageId: id(30),
  sourceRef: "=formula", receivedAt: "2026-10-11T00:00:00Z", correctsReceiptId: null, packageCount: 6, packageVolumeMl: 750,
  producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, reversed: false, reversedAt: null, correctionEventId: null };
const submission = { mode: "reverse" as const, operationKey: id(40), expectedActorUserId: scope.actorUserId, receiptId: historyRow.receiptId, reason: "Wrong delivery", sourceRef: "COR-1" };
const result = { version: 1 as const, operationId: id(41), operationKey: submission.operationKey, kind: "reverse" as const,
  receiptId: null, reversedReceiptId: historyRow.receiptId, eventIds: [id(42)], committedAt: "2026-10-11T01:00:00Z" };
beforeEach(() => localStorage.clear());
describe("receiving edit and immutable correction recovery", () => {
  it("preserves fresh drafts and terminal outcomes against stale autosave, begin, settlement and clear",()=>{const original:CorrectionState={version:1,scope,draft:{row:historyRow,mode:"reverse",reason:"Original draft",sourceRef:"COR",packageCount:"6",candidate:null},journal:{submission,canonicalSubmission:JSON.stringify(submission),label:historyRow,status:"uncertain"}};beginCorrectionOperation(original,null);saveCorrectionState({...original,draft:{...original.draft!,reason:"New raw draft"}});const confirmed=advanceCorrectionOutcome(scope,submission,{status:"confirmed",result})!;expect(confirmed.draft?.reason).toBe("New raw draft");expect(saveCorrectionState({...original,draft:{...original.draft!,sourceRef:"Fresh edit"}})).toBe(true);expect(readCorrectionState(scope).journal).toEqual(confirmed.journal);const newer={...confirmed,journal:{...original.journal!,submission:{...submission,operationKey:id(80)},canonicalSubmission:JSON.stringify({...submission,operationKey:id(80)})}};expect(beginCorrectionOperation(newer,original.journal)).toBeNull();expect(beginCorrectionOperation(newer,confirmed.journal)).not.toBeNull();expect(clearCorrectionOperation(scope,confirmed.journal!)).toBeNull();expect(advanceCorrectionOutcome(scope,submission,{status:"uncertain"})).toBeNull();const nextConfirmed=advanceCorrectionOutcome(scope,newer.journal.submission,{status:"confirmed",result:{...result,operationKey:id(80)}})!;expect(saveCorrectionState(original)).toBe(false);expect(clearCorrectionOperation(scope,confirmed.journal!)).toBeNull();expect(readCorrectionState(scope)).toEqual(nextConfirmed);});
  it("retains raw editable fields across reload and never reads another actor's draft", () => {
    const draft = { version: 1 as const, scope, query: "Original label", packageCount: "1.5", sourceRef: "Manual draft", attempt: null };
    expect(saveReceivingDraft(draft)).toBe(true); expect(readReceivingDraft(scope)).toEqual(draft);
    expect(readReceivingDraft({ ...scope, actorUserId: id(91) })).toBeNull();
  });
  it("preserves an exact uncertain correction and refuses changed/removed payload or foreign scope", () => {
    const state: CorrectionState = { version: 1, scope, draft: null, journal: { submission, canonicalSubmission: JSON.stringify(submission), label: historyRow, status: "uncertain" } };
    expect(beginCorrectionOperation(state,null)).toEqual(state);
    expect(saveCorrectionState({ ...state, journal: null })).toBe(false);
    expect(saveCorrectionState({ ...state, journal: { ...state.journal!, submission: { ...submission, reason: "Changed" } } })).toBe(false);
    expect(saveCorrectionState({ ...state, scope: { ...scope, businessId: id(99) } })).toBe(false);
    expect(readCorrectionState(scope)).toEqual(state);
    const confirmed=advanceCorrectionOutcome(scope,submission,{status:"confirmed",result})!;
    expect(clearCorrectionOperation(scope,confirmed.journal!)?.journal).toBeNull();
  });
  it("writes only over the draft this window last knew", () => {
    const draft = (reason: string): CorrectionState => ({ version: 1, scope, draft: { row: historyRow, mode: "reverse", reason, sourceRef: "COR", packageCount: "6", candidate: null }, journal: null });
    expect(saveCorrectionState(draft("a"), undefined, null)).toBe(true); expect(saveCorrectionState(draft("b"), undefined, null)).toBe(false);
    const sending: CorrectionState = { ...draft("b"), journal: { submission, canonicalSubmission: JSON.stringify(submission), label: historyRow, status: "uncertain" } };
    expect(beginCorrectionOperation(sending, null, undefined, draft("b").draft)).toBeNull(); expect(readCorrectionState(scope)).toEqual(draft("a"));
    expect(saveCorrectionState(draft("b"), undefined, draft("a").draft)).toBe(true);
  });
  it("matches correction mode/target/events and formula-protects cost-free history export", () => {
    expect(matchingCorrection(submission, result)).toBe(true);
    for (const changed of [{ kind: "receive" }, { reversedReceiptId: id(99) }, { receiptId: id(99) }, { eventIds: [] }, { operationKey: id(99) }]) expect(matchingCorrection(submission, { ...result, ...changed })).toBe(false);
    const csv = receiptHistoryCsv([historyRow]); expect(csv).toContain("'=formula"); expect(csv).not.toContain("cost");
    expect(csv).toContain("corrects_receipt_id"); expect(csv).toContain("correction_event_id");
  });
});
