import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "./fixtures.test-helper";
import { countFormKey, countLotTargetKey, freshCountForm, readCountForm, readCountFormSnapshot, saveCountFormAgainst, retireCountSession, isCountSessionRetired, readCountRetiredSessions, readCountRecoverySnapshot } from "./count-form";
const session = { version: 1 as const, kind: "count_session" as const, sessionId: id(50), operationKey: id(51), scope,
  cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [{ lotId: id(30), custodyLocationId: id(31), packageCount: 6, postingVersion: 2 }] };
function store() { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, raw: string) => { values.set(key, raw); }, removeItem: (key: string) => { values.delete(key); } }; }
describe("count form exact storage retention and location targets", () => {
  it("keeps observations independent for one lot at multiple locations", () => {
    const f = freshCountForm(id(90), { ...session, lots: [...session.lots, { ...session.lots[0], custodyLocationId: id(32), packageCount: 4 }] });
    expect(f.version).toBe(2); expect(f.sealedTargets).toEqual({ [`${id(30)}:${id(31)}`]: "6", [`${id(30)}:${id(32)}`]: "4" });
    f.sealedTargets[countLotTargetKey(f.session.lots[1])] = "3";
    expect(f.sealedTargets[countLotTargetKey(f.session.lots[0])]).toBe("6");
  });
  it("normalizes unambiguous legacy observations in memory without changing original bytes", () => {
    const s = store(), key = countFormKey(id(90), scope);
    const legacy = { ...freshCountForm(id(90), session), version: 1, sealedTargets: { [id(30)]: "5" } };
    const raw = JSON.stringify(legacy, null, 2); s.setItem(key, raw);
    expect(readCountFormSnapshot(s, id(90), scope)).toMatchObject({ raw, form: { version: 2, sealedTargets: { [`${id(30)}:${id(31)}`]: "5" } } });
    expect(s.getItem(key)).toBe(raw);
  });
  it("preserves ambiguous legacy forms and reports a specific recovery reason", () => {
    const s = store(), key = countFormKey(id(90), scope);
    const legacy = { ...freshCountForm(id(90), session), version: 1, session: { ...session, lots: [...session.lots, { ...session.lots[0], custodyLocationId: id(32) }] }, sealedTargets: { [id(30)]: "5" } };
    const raw = JSON.stringify(legacy); s.setItem(key, raw);
    expect(() => readCountForm(s, id(90), scope)).toThrow("ambiguous_legacy_count_locations");
    expect(saveCountFormAgainst(s, freshCountForm(id(90), session), raw)).toBe(false); expect(s.getItem(key)).toBe(raw);
  });
  it.each(["{broken", ""])("never overwrites corrupt retained bytes %j", raw => {
    const s = store(), key = countFormKey(id(90), scope); s.setItem(key, raw);
    expect(saveCountFormAgainst(s, freshCountForm(id(90), session), raw)).toBe(false); expect(s.getItem(key)).toBe(raw);
  });
  it("compares original bytes and refuses another tab's observations", () => {
    const s = store(), f = freshCountForm(id(90), session), key = countFormKey(id(90), scope);
    expect(saveCountFormAgainst(s, f, null)).toBe(true); const old = s.getItem(key);
    const other = { ...f, openTargets: { [bottle.bottleId]: "300" } }; s.setItem(key, JSON.stringify(other));
    expect(saveCountFormAgainst(s, { ...f, openTargets: { [bottle.bottleId]: "350" } }, old)).toBe(false);
    expect(readCountForm(s, id(90), scope)).toEqual(other);
  });  it("retains all retirement history beyond 1000 entries without pruning or migration", () => {
    const s = store(), key = `${countFormKey(id(90), scope)}:retired`;
    const history = Array.from({ length: 1000 }, (_, index) => id(100 + index));
    const raw = JSON.stringify({ version: 1, actorUserId: id(90), scope, sessionIds: history }); s.setItem(key, raw);
    expect(readCountRetiredSessions(s, id(90), scope)).toEqual(history); expect(s.getItem(key)).toBe(raw);
    expect(retireCountSession(s, id(90), scope, id(1200))).toBe(true);
    expect(readCountRetiredSessions(s, id(90), scope)).toEqual([...history, id(1200)]);
    expect(isCountSessionRetired(s, id(90), scope, history[0])).toBe(true);
    expect(isCountSessionRetired(s, id(90), scope, id(1200))).toBe(true);
  });
  it("preserves corrupt retirement history and treats retired form reads as read-only", () => {
    const s = store(), key = `${countFormKey(id(90), scope)}:retired`, f = freshCountForm(id(90), session);
    saveCountFormAgainst(s, f, null); s.setItem(key, "broken");
    expect(retireCountSession(s, id(90), scope, session.sessionId)).toBe(false); expect(s.getItem(key)).toBe("broken");
    expect(() => readCountRecoverySnapshot(s, id(90), scope)).toThrow();
    s.removeItem(key); expect(retireCountSession(s, id(90), scope, session.sessionId)).toBe(true);
    const formRaw = s.getItem(countFormKey(id(90), scope)), historyRaw = s.getItem(key);
    expect(readCountRecoverySnapshot(s, id(90), scope)).toMatchObject({ retired: true, form: f });
    expect(s.getItem(countFormKey(id(90), scope))).toBe(formRaw); expect(s.getItem(key)).toBe(historyRaw);
  });

});
