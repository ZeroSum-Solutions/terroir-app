import { beforeEach, describe, expect, it } from "vitest";
import { bottle, id, scope, TestStorage } from "./fixtures.test-helper";
import { historyFixture } from "./bottle-history.test-helper";
import { findInHistory } from "./history-receipt";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand, type ServiceCommand } from "./physical-command";
import { physicalRecoveryKey, readPhysicalJournalSnapshot, type PhysicalJournal } from "./physical-recovery";
import { canonicalPhysicalRequest, type PhysicalRequest } from "./physical-request";
import { answerEffect, applyAnswer, beginAttempt, clearRejected, isConfirmedKey, noteConfirmed, readLastConfirmed, undoAttempt } from "./service-attempts";

const user = id(90), key = physicalRecoveryKey(user, scope, "service");
const pour = (operation: number, amountMl = 125): PhysicalRequest => ({ version: 1, actorUserId: user, scope, operationKey: id(operation), action: "service",
  command: createServiceCommand(bottle, scope, { operationKey: id(operation), kind: "pour", amountMl }) });
const receipt = (request: PhysicalRequest) => ({ version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalServicePayload(request.command as ServiceCommand),
  eventId: id(70), postState: previewServiceCommand(request.command as ServiceCommand, bottle, scope), replayed: false });
let storage: TestStorage;
const stored = () => readPhysicalJournalSnapshot(storage, user, scope, "service");
beforeEach(() => { storage = new TestStorage(); });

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
    beginAttempt(storage, stored(), pour(50)); expect(() => clearRejected(storage, stored())).toThrow();
    const second = beginAttempt(storage, stored(), pour(50)); applyAnswer(storage, stored(), second, { kind: "refused" });
    expect(stored().journal).toMatchObject({ status: "uncertain", rejected: true, attempt: 2 });
    const seen = stored(); beginAttempt(storage, stored(), pour(50)); expect(stored().journal!.rejected).toBeUndefined(); expect(() => clearRejected(storage, seen)).toThrow();
    applyAnswer(storage, stored(), stored(), { kind: "refused" }); clearRejected(storage, stored()); expect(stored().journal).toBeNull();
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
