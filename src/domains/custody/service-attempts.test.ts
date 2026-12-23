import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope, TestStorage } from "./fixtures.test-helper";
import type { BottleHistoryEvent } from "./bottle-history";
import { historyEvent, historyFixture } from "./bottle-history.test-helper";
import { findInHistory } from "./history-receipt";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand, type ServiceCommand } from "./physical-command";
import { physicalRecoveryKey, readPhysicalJournalSnapshot, type PhysicalJournal } from "./physical-recovery";
import { canonicalPhysicalRequest, type PhysicalRequest } from "./physical-request";
import { answerEffect, applyAnswer, beginAttempt, beginClearing, CLEAR_WAIT_MS, endClearing, isConfirmedKey, noteConfirmed, readLastConfirmed, startClearWait, undoAttempt } from "./service-attempts";
import { createDisposalCommand } from "./write-off";

const user = id(90), key = physicalRecoveryKey(user, scope, "service");
const pour = (operation: number, amountMl = 125): PhysicalRequest => ({ version: 1, actorUserId: user, scope, operationKey: id(operation), action: "service",
  command: createServiceCommand(bottle, scope, { operationKey: id(operation), kind: "pour", amountMl }) });
const receipt = (request: PhysicalRequest) => ({ version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalServicePayload(request.command as ServiceCommand),
  eventId: id(70), postState: previewServiceCommand(request.command as ServiceCommand, bottle, scope), replayed: false });
let storage: TestStorage;
const stored = () => readPhysicalJournalSnapshot(storage, user, scope, "service");
beforeEach(() => { storage = new TestStorage(); });
afterEach(() => { vi.restoreAllMocks(); });
/** Looks at the history right after the wait. */
const afterWait = () => { const at = stored().journal!.sentAt! + CLEAR_WAIT_MS; vi.spyOn(Date, "now").mockReturnValue(at); return at; };

describe("numbered tries", () => {
  it("counts each try, also one from before tries were numbered", () => {
    const first = beginAttempt(storage, stored(), pour(50));
    expect(first.journal).toMatchObject({ status: "uncertain", attempt: 1 });
    expect(beginAttempt(storage, stored(), pour(50)).journal!.attempt).toBe(2);
    storage.values.set(key, JSON.stringify({ version: 1, request: pour(50), canonicalRequest: canonicalPhysicalRequest(pour(50)), status: "uncertain" }));
    expect(beginAttempt(storage, stored(), pour(50)).journal!.attempt).toBe(2);
    storage.clear(); expect(beginAttempt(storage, stored(), pour(50), 1).journal!.attempt).toBe(2);
  });
  it("never replaces an entry without an answer, or sends one again that has its answer", () => {
    beginAttempt(storage, stored(), pour(50)); expect(() => beginAttempt(storage, stored(), pour(51))).toThrow();
    applyAnswer(storage, stored(), stored(), { kind: "stale" }); expect(() => beginAttempt(storage, stored(), pour(50))).toThrow();
  });
  it("puts back exactly what was stored when nothing was sent, and nothing over another tab's change", () => {
    const empty = stored(); undoAttempt(storage, beginAttempt(storage, empty, pour(50)), empty); expect(storage.values.has(key)).toBe(false);
    beginAttempt(storage, stored(), pour(50)); applyAnswer(storage, stored(), stored(), { kind: "confirmed", receipt: receipt(pour(50)) });
    const before = stored(), begun = beginAttempt(storage, before, pour(51)); undoAttempt(storage, begun, before); expect(storage.getItem(key)).toBe(before.raw);
    const mine = beginAttempt(storage, stored(), pour(51)); beginAttempt(storage, stored(), pour(51)); expect(() => undoAttempt(storage, mine, before)).toThrow();
    expect(stored().journal!.attempt).toBe(2);
  });
});

describe("what an answer settles", () => {
  const journal = (operation: number, status: PhysicalJournal["status"], attempt: number) => ({ version: 1, request: pour(operation), canonicalRequest: canonicalPhysicalRequest(pour(operation)), status, attempt }) as PhysicalJournal;
  it.each([
    // kind, try that was answered, still the latest try, effect
    ["refused", 1, true, "conflict"], ["refused", 2, true, "rejected"], ["refused", 1, false, "adopt"], ["refused", 2, false, "adopt"],
    ["stale", 1, true, "stale"], ["stale", 2, true, "stale"], ["stale", 1, false, "adopt"], ["conflict", 1, false, "adopt"], ["conflict", 2, true, "conflict"],
    ["uncertain", 1, true, "adopt"], ["confirmed", 1, true, "confirmed"], ["confirmed", 1, false, "confirmed"],
  ] as const)("%s for try %i, latest %s: %s", (kind, attempt, latest, effect) => {
    expect(answerEffect(journal(50, "uncertain", latest ? attempt : attempt + 1), journal(50, "uncertain", attempt), latest, kind)).toBe(effect);
  });
  it.each(["stale", "conflict"] as const)("lets a receipt replace a stored %s, and leaves another entry's place alone", status => {
    expect(answerEffect(journal(50, status, 1), journal(50, "uncertain", 1), false, "confirmed")).toBe("confirmed");
    expect(answerEffect(journal(51, status, 1), journal(50, "uncertain", 1), false, "confirmed")).toBe("recorded-elsewhere");
    expect(answerEffect(null, journal(50, "uncertain", 1), false, "confirmed")).toBe("confirmed");
    expect(answerEffect(journal(50, "confirmed", 1), journal(50, "uncertain", 1), false, status)).toBe("adopt");
  });
  it("keeps the entry of a refused later try until a person clears exactly that one", () => {
    beginAttempt(storage, stored(), pour(50)); expect(() => beginClearing(storage, stored(), "absent")).toThrow(); expect(() => endClearing(storage, stored())).toThrow();
    const second = beginAttempt(storage, stored(), pour(50)); applyAnswer(storage, stored(), second, { kind: "refused" });
    expect(stored().journal).toMatchObject({ status: "uncertain", rejected: true, attempt: 2 });
    const seen = stored(); beginAttempt(storage, stored(), pour(50)); expect(stored().journal!.rejected).toBeUndefined(); expect(() => beginClearing(storage, seen, "absent")).toThrow();
    applyAnswer(storage, stored(), stored(), { kind: "refused" }); expect(() => beginClearing(storage, stored(), "refused")).toThrow(); expect(() => endClearing(storage, stored())).toThrow();
    beginClearing(storage, stored(), "absent", afterWait()); expect(() => beginAttempt(storage, stored(), pour(50))).toThrow(); expect(() => beginAttempt(storage, stored(), pour(51))).toThrow();
    endClearing(storage, stored()); expect(stored().journal).toBeNull();
  });
  it("clears one the server won't check only on a look that began after the wait", () => {
    beginAttempt(storage, stored(), pour(50)); beginAttempt(storage, stored(), pour(50)); applyAnswer(storage, stored(), stored(), { kind: "refused" });
    const { sentAt } = stored().journal!, at = afterWait(), before = storage.getItem(key); expect(at).toBe(sentAt! + 120_000);
    // Never looked, looked too early, looked in the future, and a last try that is still to come.
    for (const looked of [undefined, at - 1, at + 1]) expect(() => beginClearing(storage, stored(), "absent", looked)).toThrow("clear_too_early");
    expect(() => beginClearing(storage, stored(), "recorded", at - 1)).toThrow("clear_too_early"); expect(storage.getItem(key)).toBe(before);
    expect(startClearWait(storage, stored()).raw).toBe(before);
    vi.spyOn(Date, "now").mockReturnValue(sentAt! - 5); expect(() => beginClearing(storage, stored(), "absent", sentAt! - 5)).toThrow("clear_too_early"); expect(startClearWait(storage, stored()).journal!.sentAt).toBe(sentAt! - 5);
  });
  it("takes a receipt over an entry that is being cleared", () => {
    const sent = beginAttempt(storage, stored(), pour(50)); beginAttempt(storage, stored(), pour(50)); applyAnswer(storage, stored(), stored(), { kind: "refused" }); beginClearing(storage, stored(), "absent", afterWait());
    applyAnswer(storage, stored(), sent, { kind: "confirmed", receipt: receipt(pour(50)) }); expect(stored().journal).toMatchObject({ status: "confirmed" }); expect(stored().journal!.clearing).toBeUndefined();
  });
  it("takes no receipt that isn't for exactly this entry", () => {
    const sent = beginAttempt(storage, stored(), pour(50));
    expect(() => applyAnswer(storage, stored(), sent, { kind: "confirmed", receipt: receipt(pour(51)) })).toThrow(); expect(stored().raw).toBe(sent.raw);
  });
});

it("remembers the last recorded entry after another takes the journal's place, for this person and venue", () => {
  expect(readLastConfirmed(storage, user, scope)).toBeNull(); noteConfirmed(storage, pour(50)); const last = readLastConfirmed(storage, user, scope);
  beginAttempt(storage, stored(), pour(51)); expect(readLastConfirmed(storage, user, scope)).toBe(last); noteConfirmed(storage, pour(51)); expect(readLastConfirmed(storage, user, scope)).not.toBe(last);
  expect(readLastConfirmed(storage, user, { ...scope, venueId: id(99) })).toBeNull();
  // A slow receipt of the earlier entry is news too: a list read after that entry, and before the later one, is still behind.
  noteConfirmed(storage, pour(50)); expect(readLastConfirmed(storage, user, scope)).not.toBe(last);
  const full = { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} }; expect(noteConfirmed(full, pour(50))).not.toBe(noteConfirmed(full, pour(50)));
  const written = [...storage.values.keys()].find(item => item.includes("service-confirmed"))!;
  expect(isConfirmedKey(written, user, scope)).toBe(true); expect(isConfirmedKey(written, id(91), scope)).toBe(false); expect(isConfirmedKey(key, user, scope)).toBe(false);
});

it("finds an entry in a bottle's history only by its own key, bottle and result", () => {
  const history = historyFixture(), event = history.events[0];
  const at = event.before, request = (amountMl: number, operationKey = event.operationKey): PhysicalRequest => ({ version: 1, actorUserId: user, scope, operationKey, action: "service", command: createServiceCommand(at, scope, { operationKey, kind: "pour", amountMl }) });
  const amount = at.remainingMl - event.after.remainingMl, found = findInHistory(history, request(amount));
  expect(found).toMatchObject({ state: "recorded", receipt: { eventId: event.eventId, operationKey: event.operationKey } });
  expect(findInHistory(history, request(amount - 1))).toEqual({ state: "different" });
  expect(findInHistory(history, request(amount, id(777)))).toEqual({ state: "absent" });
  expect(findInHistory({ ...history, bottle: { ...history.bottle, bottleId: id(99) } }, request(amount)).state).toBe("different");
});

describe("an entry's history row has to be that entry", () => {
  const at = { ...bottle, remainingMl: 625, stateVersion: 2 }, closed = { ...bottle, remainingMl: 0, status: "closed" as const, stateVersion: 3 };
  const request = (command: ServiceCommand): PhysicalRequest => ({ version: 1, actorUserId: user, scope, operationKey: command.operationKey, action: "service", command });
  const one = (event: Partial<BottleHistoryEvent>) => { const row = historyEvent(2, { before: at, after: { ...at, remainingMl: 500, stateVersion: 3 }, ...event }); return historyFixture({ bottle: { ...row.after }, events: [historyEvent(), row] }); };
  const command = createServiceCommand(at, scope, { operationKey: id(202), kind: "pour", amountMl: 125 });
  it.each([
    ["another kind of entry", { kind: "waste" as const }],
    ["another person's entry", { actorRef: id(77) }],
    ["another level before it", { before: { ...at, remainingMl: 700 } }],
    ["another version before it", { before: { ...at, stateVersion: 1 } }],
    ["another level after it", { after: { ...at, remainingMl: 400, stateVersion: 3 } }],
  ])("doesn't take %s for the pour", (_name, event) => {
    expect(findInHistory(one({}), request(command)).state).toBe("recorded"); expect(findInHistory(one(event), request(command)).state).toBe("different");
  });
  it("tells a whole-bottle sale from a write-off with the same result", () => {
    const sealed = { ...bottle, status: "sealed" as const, remainingMl: 750, stateVersion: 1 }, after = { ...closed, stateVersion: 2 };
    const sale: PhysicalRequest = { version: 1, actorUserId: user, scope, operationKey: id(201), action: "write_off", command: createDisposalCommand(sealed, scope, { operationKey: id(201), kind: "sell_bottle" }) };
    const sold = (kind: "pour" | "write_off") => historyFixture({ bottle: after, events: [historyEvent(1, { kind, before: sealed, after })] });
    expect(findInHistory(sold("pour"), sale).state).toBe("recorded"); expect(findInHistory(sold("write_off"), sale).state).toBe("different");
  });
  it("takes an undo only of the entry it names", () => {
    const later = { ...bottle, remainingMl: 500, stateVersion: 3 }, back = { ...bottle, remainingMl: 625, stateVersion: 4 };
    const events = (reversesEventId: string) => historyFixture({ bottle: back, events: [historyEvent(), historyEvent(2, { before: at, after: later }), historyEvent(3, { kind: "undo", before: later, after: back, reversesEventId })] });
    const undo = request(createServiceCommand(later, scope, { operationKey: id(203), kind: "undo", reversalOfOperationKey: id(202), restoreMl: 125, confirmsSameBottlePresent: true }));
    expect(findInHistory(events(id(102)), undo).state).toBe("recorded"); expect(findInHistory(events(id(101)), undo).state).toBe("different");
  });
});
