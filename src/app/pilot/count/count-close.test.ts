import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countFormKey, freshCountForm, readCountForm, retireCountSession, saveCountForm } from "@/domains/custody/count-form";
import { countPlanKey } from "@/domains/custody/count-plan-recovery";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { closeCount } from "./count-close";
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
