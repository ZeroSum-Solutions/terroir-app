import { beforeEach, describe, expect, it } from "vitest";
import { bottle, id, scope, TestStorage } from "./fixtures.test-helper";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand, type ServiceCommand } from "./physical-command";
import { physicalRecoveryKey, readPhysicalJournalSnapshot } from "./physical-recovery";
import { canonicalPhysicalRequest, type PhysicalRequest } from "./physical-request";
import { clearUnreadableSent, closeMark, dropRefusedSent, keepSent, markFrom, markRequest, markStage, markState, noteAttempt, readSent, sentPrefix, settleAnswer, syncSent, takeBackSent, type SentRecord } from "./service-sent";
import { readLastConfirmed } from "./service-attempts";
import { canonicalPourCompPayload, createDisposalCommand, type PourCompCommand } from "./write-off";

const user = id(90), GUEST = markFrom(id(60), "guest", "  birthday ");
const pour = (key: number, amountMl = 125): PhysicalRequest => ({ version: 1, actorUserId: user, scope, operationKey: id(key), action: "service",
  command: createServiceCommand(bottle, scope, { operationKey: id(key), kind: "pour", amountMl }) });
const pourReceipt = (request: PhysicalRequest, eventId = id(70)) => {
  const command = request.command as ServiceCommand;
  return { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalServicePayload(command), eventId, postState: previewServiceCommand(command, bottle, scope), replayed: false };
};
const markReceipt = (request: PhysicalRequest) => {
  const command = request.command as PourCompCommand;
  return { version: 1, kind: "pour_comp", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalPourCompPayload(command), compId: id(71), pourEventId: command.pourEventId, stockEffect: "none", replayed: false };
};
const journalKey = physicalRecoveryKey(user, scope, "service");
let storage: TestStorage;
const journal = (request: PhysicalRequest, status: string, receipt?: unknown) => storage.values.set(journalKey, JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status, ...(receipt ? { receipt } : {}) }));
const records = () => readSent(storage, user, scope).records;
const only = (): SentRecord => { expect(records()).toHaveLength(1); return records()[0]; };
/** A pour kept with its mark, and recorded. */
function recorded() { const request = pour(50); expect(keepSent(storage, request, GUEST)).toBe("kept"); journal(request, "confirmed", pourReceipt(request)); syncSent(storage, user, scope); return only(); }
beforeEach(() => { storage = new TestStorage(); });

describe("what was confirmed, kept before it is sent", () => {
  it("keeps the exact pour with both keys and the confirmed reason and note", () => {
    keepSent(storage, pour(50), GUEST);
    expect(only()).toMatchObject({ request: pour(50), mark: { operationKey: id(60), reason: "guest", note: "birthday" } });
    expect(markRequest(only())).toBeNull(); expect(markStage(only(), null)).toBe("pour-unanswered");
  });
  it("builds the mark only from its own pour's receipt", () => {
    const record = recorded(), mark = markRequest(record)!;
    expect(mark).toMatchObject({ operationKey: id(60), action: "comp", command: { pourEventId: id(70), bottleId: bottle.bottleId, amountMl: 125, reason: "guest", note: "birthday" } });
    expect(markStage(record, null)).toBe("unsent"); expect(markState(storage, mark)).toBe("open");
    for (const change of [{ reason: "staff" }, { note: null }, { pourEventId: id(72) }, { amountMl: 126 }]) {
      expect(markState(storage, { ...mark, command: { ...mark.command, ...change } } as PhysicalRequest)).toBe("closed");
    }
  });
  it("never takes the receipt of another pour of the same bottle, version and amount", () => {
    keepSent(storage, pour(50), GUEST); journal(pour(51), "confirmed", pourReceipt(pour(51)));
    syncSent(storage, user, scope); expect(only().receipt).toBeUndefined(); expect(markRequest(only())).toBeNull();
  });
  it("gives an ordinary pour no mark, and forgets it once answered", () => {
    keepSent(storage, pour(50)); expect(markRequest(only())).toBeNull(); expect(markStage(only(), null)).toBeNull();
    journal(pour(50), "confirmed", pourReceipt(pour(50))); syncSent(storage, user, scope); expect(records()).toEqual([]);
  });
  it.each(["stale", "conflict"])("forgets a pour the server refused as %s only when it is discarded", status => {
    keepSent(storage, pour(50), GUEST); expect(dropRefusedSent(storage, pour(50))).toBe(false); journal(pour(50), status); syncSent(storage, user, scope);
    expect(markRequest(only())).toBeNull(); expect(dropRefusedSent(storage, pour(51))).toBe(false); expect(dropRefusedSent(storage, pour(50))).toBe(true); expect(records()).toEqual([]);
  });
  it("keeps the receipt after the mark takes the journal's place, and settles only on the same mark", () => {
    const mark = markRequest(recorded())!;
    journal(mark, "uncertain"); syncSent(storage, user, scope);
    expect(markStage(only(), { version: 1, request: mark, canonicalRequest: "", status: "uncertain" })).toBe("waiting"); expect(markRequest(only())).toEqual(mark);
    const other = { ...mark, command: { ...mark.command, reason: "staff" } } as PhysicalRequest;
    journal(other, "confirmed", markReceipt(other)); syncSent(storage, user, scope); expect(only().outcome).toBeUndefined();
    journal(mark, "confirmed", markReceipt(mark)); syncSent(storage, user, scope); expect(only().outcome).toBe("marked"); expect(markState(storage, mark)).toBe("closed");
  });
});

describe("one operation at a time, across tabs", () => {
  it("refuses a new one while another has no answer or an unfinished mark", () => {
    keepSent(storage, pour(50)); expect(keepSent(storage, pour(51))).toBe("other"); expect(keepSent(storage, pour(50))).toBe("again"); expect(records()).toHaveLength(1);
    storage.clear(); recorded(); expect(keepSent(storage, pour(51))).toBe("other"); expect(only().mark).toEqual(GUEST);
  });
  it("refuses while the journal holds one that was never kept here, such as one from the previous version", () => {
    journal(pour(49), "uncertain"); expect(keepSent(storage, pour(51))).toBe("other"); expect(keepSent(storage, pour(49))).toBe("kept");
  });
  it("takes its own back when another tab saved at the same moment", () => {
    const real = storage.setItem.bind(storage); let raced = false;
    storage.setItem = (key, value) => { real(key, value); if (!raced) { raced = true; const theirs = pour(51); real(`${sentPrefix(user, scope)}${id(51)}`, JSON.stringify({ version: 1, savedAt: 1, request: theirs })); } };
    expect(keepSent(storage, pour(50), GUEST)).toBe("other"); expect(records().map(record => record.request.operationKey)).toEqual([id(51)]);
  });
  it("drops finished ones when the next operation is kept", () => {
    const record = recorded(); expect(closeMark(storage, record, "left")).toBe("closed"); expect(records()).toHaveLength(1);
    expect(keepSent(storage, pour(51))).toBe("kept"); expect(records().map(item => item.request.operationKey)).toEqual([id(51)]);
  });
  it("takes back only what the journal doesn't hold: that one may have been sent", () => {
    keepSent(storage, pour(50), GUEST); journal(pour(50), "uncertain"); takeBackSent(storage, pour(50)); expect(only().mark).toEqual(GUEST);
    storage.values.delete(journalKey); takeBackSent(storage, pour(50)); expect(records()).toEqual([]);
  });
  it.each(["throw", "drop"] as const)("isn't kept, so isn't sent, when a write is lost (%s)", mode => {
    storage.writeMode = mode; expect(keepSent(storage, pour(50))).toBe("failed"); storage.writeMode = "normal"; expect(records()).toEqual([]);
  });
  it("sends nothing without storage", () => { expect(keepSent(null, pour(50))).toBe("failed"); });
});

describe("leaving a pour as an ordinary one", () => {
  it("stops the mark for good", () => {
    const record = recorded(), mark = markRequest(record)!;
    expect(closeMark(storage, record, "left")).toBe("closed"); expect(markState(storage, mark)).toBe("left"); expect(markStage(only(), null)).toBe("closed");
  });
  it("loses to a tab that already started sending", () => {
    const record = recorded(), mark = markRequest(record)!; journal(mark, "uncertain");
    expect(closeMark(storage, record, "left")).toBe("sent"); expect(only().outcome).toBeUndefined();
  });
  it("stays when a send starts while it is being written, so that send stops at its last check", () => {
    const record = recorded(), mark = markRequest(record)!, real = storage.setItem.bind(storage);
    storage.setItem = (key, value) => { real(key, value); storage.setItem = real; journal(mark, "uncertain"); };
    expect(closeMark(storage, record, "left")).toBe("sent"); expect(only().outcome).toBe("left"); expect(markState(storage, mark)).toBe("left");
  });
  it("can follow a refusal", () => {
    const record = recorded(); journal(markRequest(record)!, "stale"); expect(closeMark(storage, record, "refused")).toBe("closed"); expect(only().outcome).toBe("refused");
  });
});

describe("what can't be trusted", () => {
  const key = () => `${sentPrefix(user, scope)}${id(50)}`;
  const put = (value: unknown, at = key()) => storage.values.set(at, typeof value === "string" ? value : JSON.stringify(value));
  const sale: PhysicalRequest = { version: 1, actorUserId: user, scope, operationKey: id(50), action: "write_off", command: createDisposalCommand({ ...bottle, status: "sealed", remainingMl: 750 }, scope, { operationKey: id(50), kind: "sell_bottle" }) };
  it.each<[string, () => void]>([
    ["broken text", () => put("{")],
    ["a mark on something that isn't a pour", () => put({ version: 1, savedAt: 1, request: sale, mark: GUEST })],
    ["another pour's receipt", () => put({ version: 1, savedAt: 1, request: pour(50), mark: GUEST, receipt: pourReceipt(pour(51)) })],
    ["an ending without a receipt", () => put({ version: 1, savedAt: 1, request: pour(50), mark: GUEST, outcome: "marked" })],
    ["a request kept under another key", () => put({ version: 1, savedAt: 1, request: pour(51) })],
    ["another person's request", () => put({ version: 1, savedAt: 1, request: { ...pour(50), actorUserId: id(91) } })],
  ])("reports %s and sends nothing until it is cleared", (_, seed) => {
    seed(); expect(readSent(storage, user, scope)).toEqual({ records: [], unreadable: [key()] });
    expect(keepSent(storage, pour(52))).toBe("unreadable"); expect(clearUnreadableSent(storage, user, scope)).toBe(true); expect(keepSent(storage, pour(52))).toBe("kept");
  });
  it("leaves other venues' records alone", () => {
    put({ version: 1, savedAt: 1, request: pour(50) }); expect(readSent(storage, user, { ...scope, venueId: id(4) }).records).toEqual([]);
  });
});

describe("records that several tabs change", () => {
  const stored = () => storage.getItem(`${sentPrefix(user, scope)}${id(50)}`)!;
  it("takes back only an entry that never left", () => {
    keepSent(storage, pour(50), GUEST); takeBackSent(storage, pour(50)); expect(records()).toEqual([]);
    keepSent(storage, pour(50), GUEST); expect(noteAttempt(storage, pour(50), 1)).toBe("noted"); takeBackSent(storage, pour(50)); expect(only().attempt).toBe(1);
  });
  it("keeps a recorded pour when its first, slow send ends after the mark took the journal's place", () => {
    const mark = markRequest(recorded())!; journal(mark, "uncertain"); takeBackSent(storage, pour(50)); expect(only().receipt).toBeDefined();
    journal(mark, "confirmed", markReceipt(mark)); syncSent(storage, user, scope); takeBackSent(storage, pour(50)); expect(only().outcome).toBe("marked");
  });
  it("notes a later try, never an earlier one, and only on an entry that is kept", () => {
    expect(noteAttempt(storage, pour(50), 1)).toBe("missing"); keepSent(storage, pour(50));
    noteAttempt(storage, pour(50), 2); noteAttempt(storage, pour(50), 1); expect(only().attempt).toBe(2);
    const before = stored(), real = storage.setItem.bind(storage); let full = true;
    storage.setItem = (key, value) => { if (full) { full = false; throw new Error("full"); } real(key, value); };
    expect(noteAttempt(storage, pour(50), 3)).toBe("failed"); expect(stored()).toBe(before);
  });
  it("never reopens a pour left as an ordinary one with an older copy, and lets only the mark's receipt replace the choice", () => {
    keepSent(storage, pour(50), GUEST); journal(pour(50), "confirmed", pourReceipt(pour(50)));
    // This tab has read the record without its receipt. Before it writes, the other tab leaves the pour as an ordinary one.
    const key = `${sentPrefix(user, scope)}${id(50)}`, real = storage.getItem.bind(storage); let reads = 0;
    storage.getItem = asked => {
      if (asked === key && ++reads === 2) storage.values.set(key, JSON.stringify({ ...JSON.parse(real(key)!), receipt: pourReceipt(pour(50)), outcome: "left" }));
      return real(asked);
    };
    syncSent(storage, user, scope); storage.getItem = real; expect(reads).toBeGreaterThan(1); expect(only().outcome).toBe("left");
    const mark = markRequest(only())!; syncSent(storage, user, scope); expect(only().outcome).toBe("left"); expect(markState(storage, mark)).toBe("left");
    journal(mark, "confirmed", markReceipt(mark)); syncSent(storage, user, scope); expect(only().outcome).toBe("marked");
  });
  it("lets go of an entry the server won't check only while the journal says so", () => {
    keepSent(storage, pour(50)); journal(pour(50), "uncertain"); expect(dropRefusedSent(storage, pour(50))).toBe(false); expect(records()).toHaveLength(1);
    storage.values.set(journalKey, JSON.stringify({ ...JSON.parse(storage.getItem(journalKey)!), attempt: 2, rejected: true })); expect(dropRefusedSent(storage, pour(50))).toBe(true); expect(records()).toEqual([]);
  });
  it("closes a mark as refused only while the journal says so", () => {
    const mark = markRequest(recorded())!; expect(dropRefusedSent(storage, mark)).toBe(false); journal(mark, "uncertain"); expect(dropRefusedSent(storage, mark)).toBe(false); expect(only().outcome).toBeUndefined();
    journal(mark, "stale"); expect(dropRefusedSent(storage, mark)).toBe(true); expect(only().outcome).toBe("refused");
  });
  it("answers with what is stored after copying, also when another tab closed the pour in between", () => {
    const request = pour(50); keepSent(storage, request, GUEST); journal(request, "confirmed", pourReceipt(request));
    const key = `${sentPrefix(user, scope)}${id(50)}`, left = JSON.stringify({ ...only(), receipt: pourReceipt(request), outcome: "left" }), read = storage.getItem.bind(storage); let done = false;
    storage.getItem = name => { const value = read(name); if (name === journalKey && !done) { done = true; storage.values.set(key, left); } return value; };
    expect(syncSent(storage, user, scope).records[0].outcome).toBe("left");
  });
  it("never puts an older copy back over what another tab saved while a try was noted", () => {
    const request = pour(50); keepSent(storage, request, GUEST);
    const key = `${sentPrefix(user, scope)}${id(50)}`, newer = JSON.stringify({ ...only(), attempt: 3, receipt: pourReceipt(request) }), set = storage.setItem.bind(storage); let done = false;
    storage.setItem = (name, value) => { set(name, value); if (name === key && !done) { done = true; storage.values.set(key, newer); } };
    expect(noteAttempt(storage, request, 1)).toBe("failed"); expect(storage.values.get(key)).toBe(newer);
  });
});

describe("one place where an entry is settled", () => {
  const settle = (request: PhysicalRequest, answer: Parameters<typeof settleAnswer>[3]) => {
    journal(request, "uncertain"); const sent = readPhysicalJournalSnapshot(storage, user, scope, "service"); return settleAnswer(storage, sent, sent, answer);
  };
  it("puts a receipt in the journal, the entry's record and the note for other tabs", () => {
    keepSent(storage, pour(50), GUEST); const receipt = pourReceipt(pour(50)), { effect, snapshot, note } = settle(pour(50), { kind: "confirmed", receipt });
    expect(effect).toBe("confirmed"); expect(snapshot.journal?.status).toBe("confirmed"); expect(only().receipt).toEqual(receipt); expect(note).toContain(id(50)); expect(readLastConfirmed(storage, user, scope)).toBe(note);
  });
  it("tells no other tab about a refusal, and leaves the entry's record for the person to discard", () => {
    keepSent(storage, pour(50), GUEST); const { snapshot, note } = settle(pour(50), { kind: "stale" });
    expect(snapshot.journal?.status).toBe("stale"); expect(note).toBeNull(); expect(readLastConfirmed(storage, user, scope)).toBeNull(); expect(only().receipt).toBeUndefined();
  });
  it("still has the answer when the record can't be written, and copies it later", () => {
    keepSent(storage, pour(50), GUEST); const set = storage.setItem.bind(storage);
    storage.setItem = (name, value) => { if (name.startsWith(sentPrefix(user, scope))) throw new Error("full"); set(name, value); };
    expect(settle(pour(50), { kind: "confirmed", receipt: pourReceipt(pour(50)) }).effect).toBe("confirmed"); expect(only().receipt).toBeUndefined();
    storage.setItem = set; syncSent(storage, user, scope); expect(only().receipt).toBeDefined();
  });
});
