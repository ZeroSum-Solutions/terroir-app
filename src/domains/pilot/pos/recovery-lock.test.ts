import { describe, expect, it, vi } from "vitest";
import { actorUserId, scope } from "./fixtures.test-helper";
import { emptyPosDraft, posKey, readPosRecovery, savePosDraft, setAsidePosRecord } from "./recovery";
import { withPosTurn } from "./recovery-lock";
import { queuedLocks } from "./recovery-lock.test-helper";

function storage() {
  const map = new Map<string, string>();
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
}
const key = posKey(actorUserId, scope), blank = { actorUserId, scope, draft: emptyPosDraft(), journal: null };
const copies = (s: ReturnType<typeof storage>) => [...s.map].filter(([name]) => name.startsWith(`${key}:damaged:`)).map(([, value]) => value);

describe("setting a damaged sales record aside", () => {
  it.each(["corrupt", "", "{}"])("keeps the exact bytes of %j in a copy, then starts empty", (raw) => {
    const s = storage();
    s.setItem(key, raw);
    expect(setAsidePosRecord(actorUserId, scope, s)).toBe("set_aside");
    expect(copies(s)).toEqual([raw]);
    expect(readPosRecovery(actorUserId, scope, s)).toEqual(blank);
  });

  it("leaves a readable record, none at all, and one of another venue alone", () => {
    const s = storage();
    expect(setAsidePosRecord(actorUserId, scope, s)).toBe("not_damaged");
    savePosDraft(blank, { ...blank.draft, sourceEventId: "7" }, s);
    const raw = s.getItem(key)!;
    expect(setAsidePosRecord(actorUserId, scope, s)).toBe("not_damaged");
    expect(s.getItem(key)).toBe(raw);
    const foreign = JSON.stringify({ ...JSON.parse(raw), scope: { ...scope, venueId: scope.tenantId } });
    s.setItem(key, foreign);
    expect(setAsidePosRecord(actorUserId, scope, s)).toBe("failed");
    expect(s.getItem(key)).toBe(foreign);
    expect(copies(s)).toEqual([]);
  });

  it("removes nothing when the copy can't be written or doesn't read back the same", () => {
    const s = storage();
    s.setItem(key, "corrupt");
    expect(setAsidePosRecord(actorUserId, scope, { ...s, setItem: () => { throw new Error("full"); } })).toBe("failed");
    expect(setAsidePosRecord(actorUserId, scope, { ...s, setItem: () => undefined })).toBe("failed");
    expect(s.getItem(key)).toBe("corrupt");
  });
});

describe("one turn at a time", () => {
  it("keeps a save another tab asked for meanwhile", async () => {
    const s = storage(), locks = queuedLocks(), said = vi.fn(), draft = { ...blank.draft, sourceEventId: "88" };
    s.setItem(key, "corrupt");
    withPosTurn<unknown>(actorUserId, scope, () => setAsidePosRecord(actorUserId, scope, s), said, vi.fn(), locks);
    withPosTurn<unknown>(actorUserId, scope, () => savePosDraft(blank, draft, s).status, said, vi.fn(), locks);
    withPosTurn<unknown>(actorUserId, scope, () => setAsidePosRecord(actorUserId, scope, s), said, vi.fn(), locks);
    await vi.waitFor(() => expect(said.mock.calls.flat()).toEqual(["set_aside", "saved", "not_damaged"]));
    expect(readPosRecovery(actorUserId, scope, s).draft).toEqual(draft);
    expect(locks.names).toEqual([key, key, key]);
  });

  it("runs at once without locks, and reports a turn that couldn't be had", async () => {
    const done = vi.fn(), failed = vi.fn();
    withPosTurn(actorUserId, scope, () => 1, done, failed, null);
    expect(done).toHaveBeenCalledWith(1);
    withPosTurn(actorUserId, scope, () => 2, done, failed, { request: async () => { throw new Error("denied"); } } as never);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(done).toHaveBeenCalledTimes(1);
  });
});
