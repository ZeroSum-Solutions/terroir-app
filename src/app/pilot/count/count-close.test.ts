import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countRequestFromForm } from "@/domains/custody/count-attempt";
import { countFormKey, freshCountForm, isCountSessionRetired, readCountForm, retireCountSession, saveCountForm } from "@/domains/custody/count-form";
import { countPlanKey } from "@/domains/custody/count-plan-recovery";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { closeCount, closeSentCount } from "./count-close";
import { countReviewKey } from "./count-progress";

const user = id(90), session = (sessionId: string) => ({ version: 1 as const, kind: "count_session" as const, sessionId, operationKey: id(51), scope,
  cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [] });
const form = freshCountForm(user, session(id(50))), retired = `${countFormKey(user, scope)}:retired`, archive = `${countPlanKey(user, scope)}:archive:${id(1)}`;
const leftOver = countReviewKey(freshCountForm(user, session(id(60))));
const quota = () => new DOMException("full", "QuotaExceededError");

/** One save that closing needs is refused while `refuses` gives a reason. */
function closing(refuses: () => Error | null, save = retired, outcome: "discarded" | "refused" = "discarded") {
  const { localStorage: backing } = window;
  const storage = { getItem: backing.getItem.bind(backing), get length() { return backing.length; }, key: backing.key.bind(backing), removeItem: backing.removeItem.bind(backing),
    setItem: (key: string, value: string) => { const error = key === save ? refuses() : null; if (error) throw error; backing.setItem(key, value); } } as unknown as Storage;
  return closeCount(storage, form, outcome, () => true);
}

beforeEach(() => {
  localStorage.clear(); saveCountForm(localStorage, form); retireCountSession(localStorage, user, scope, id(60));
  localStorage.setItem(leftOver, "old ticks"); localStorage.setItem(archive, "finished");
});
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("closing a count when the device refuses a save", () => {
  it("clears what closed counts left over, and closes, when only that makes room", () => {
    expect(closing(() => localStorage.getItem(leftOver) === null ? null : quota())).toEqual({ ok: true });
    expect(localStorage.getItem(leftOver)).toBeNull(); expect(readCountForm(localStorage, user, scope)).toBeNull();
  });
  it("keeps the numbers when the device stays full", () => {
    expect(closing(quota)).toMatchObject({ ok: false, closed: false }); expect(readCountForm(localStorage, user, scope)).toEqual(form);
  });
  it.each([["mark it closed", retired, "discarded"], ["keep the refused numbers", `${countFormKey(user, scope)}:refused`, "refused"]] as const)("removes nothing when it can’t %s for another reason than room", (_what, save, outcome) => {
    expect(closing(() => new Error("refused"), save, outcome)).toMatchObject({ ok: false, closed: false });
    expect(localStorage.getItem(leftOver)).toBe("old ticks"); expect(localStorage.getItem(archive)).toBe("finished"); expect(readCountForm(localStorage, user, scope)).toEqual(form);
  });
});

describe("discarding a refused count on a full device", () => {
  const key = countFormKey(user, scope), copy = `${key}:refused`;
  /** Room for `spare` characters beyond what is saved now, or for no copy at all. */
  function full(spare: number, copies = true) {
    const { localStorage: backing } = window, used = (but: string) => Object.keys(backing).reduce((sum, name) => sum + (name === but ? 0 : name.length + backing.getItem(name)!.length), 0);
    const room = used("") + spare;
    return { getItem: backing.getItem.bind(backing), get length() { return backing.length; }, key: backing.key.bind(backing), removeItem: backing.removeItem.bind(backing),
      setItem: (name: string, value: string) => { if (name === copy && !copies || used(name) + name.length + value.length > room) throw quota(); backing.setItem(name, value); } } as unknown as Storage;
  }
  it("moves the numbers when there is no room for a second copy, and closes", () => {
    const text = JSON.stringify(form); expect(closeCount(full(100), form, "refused", () => true)).toEqual({ ok: true });
    expect(localStorage.getItem(copy)).toBe(text); expect(localStorage.getItem(key)).toBeNull(); expect(isCountSessionRetired(localStorage, user, scope, id(50))).toBe(true);
  });
  it("says so when even that fails, and can be finished from what was sent", () => {
    const result = closeCount(full(100, false), form, "refused", () => true); expect(result).toMatchObject({ ok: false, closed: true });
    const request = countRequestFromForm(form, id(47)); if (request.action !== "count") throw new Error("fixture");
    expect(closeSentCount(localStorage, request, () => true)).toEqual({ ok: true }); expect(localStorage.getItem(copy)).toContain(id(47));
  });
  it("keeps the numbers when the count can’t be marked closed either", () => {
    localStorage.removeItem(leftOver); localStorage.removeItem(archive);
    expect(closeCount(full(0), form, "refused", () => true)).toMatchObject({ ok: false, closed: false }); expect(readCountForm(localStorage, user, scope)).toEqual(form); expect(localStorage.getItem(copy)).toBeNull();
  });
});

describe("discarding a refused count by what is saved here", () => {
  const key = countFormKey(user, scope), refusedCopy = `${key}:refused`;
  const request = countRequestFromForm(form, id(47)); if (request.action !== "count") throw new Error("fixture");
  const sent = request;
  /** The saved numbers read well `reads` times, and not after that. */
  function discard(reads = Infinity) {
    const { localStorage: backing } = window;
    const storage = { getItem: (name: string) => { if (name === key && reads-- <= 0) throw new Error("unreadable"); return backing.getItem(name); }, get length() { return backing.length; }, key: backing.key.bind(backing),
      removeItem: backing.removeItem.bind(backing), setItem: backing.setItem.bind(backing) } as unknown as Storage;
    return closeSentCount(storage, sent, () => true);
  }
  it.each([[0, "couldn’t be read"], [1, "can be read again"]])("keeps the refusal when only %i reads of its numbers work", (reads, message) => {
    const result = discard(reads); expect(result).toMatchObject({ ok: false, closed: false }); expect(result && !result.ok && result.message).toContain(message);
    expect(readCountForm(localStorage, user, scope)).toEqual(form); expect(localStorage.getItem(refusedCopy)).toBeNull();
  });
  it("keeps the refusal when nobody can tell whose numbers are saved", () => {
    localStorage.setItem(key, "{broken"); expect(discard()).toMatchObject({ ok: false, closed: false }); expect(localStorage.getItem(key)).toBe("{broken");
  });
  it("leaves another count’s numbers alone, and lets the refusal go", () => {
    const other = freshCountForm(user, session(id(61))); saveCountForm(localStorage, other); expect(discard()).toBeNull(); expect(readCountForm(localStorage, user, scope)).toEqual(other);
  });
  it("lets the refusal go for an older count that is set aside on its own", () => {
    const lot = { lotId: id(30), custodyLocationId: id(31), packageCount: 4, postingVersion: 2 };
    const raw = JSON.stringify({ ...freshCountForm(user, { ...session(id(50)), lots: [lot, { ...lot, custodyLocationId: id(35) }] }), version: 1, sealedTargets: { [lot.lotId]: "7" } });
    localStorage.setItem(key, raw); expect(discard()).toBeNull(); expect(localStorage.getItem(key)).toBe(raw);
  });
  it("keeps what was sent when the numbers are gone", () => { localStorage.removeItem(key); discard(); expect(localStorage.getItem(refusedCopy)).toContain(id(47)); });
});
