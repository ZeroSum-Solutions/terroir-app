import { describe, expect, it } from "vitest";
import { adviceConflict, discardUnreadable, replaceUnreadable, settleAdviceConflict } from "./conflict";
import { adviceStorageKey, emptyAssertion, type AdviceDraft } from "./recovery";
import { assertion, id, receipt, scope } from "./fixtures.test-helper";

const draft = (sourceRef: string, journal: AdviceDraft["journal"] = null): AdviceDraft => ({ scope, query: "", task: "pairing", assertion: { ...emptyAssertion(), sourceRef }, journal });
const sent = (n: number, status: "uncertain" | "rejected" = "uncertain") => ({ request: { ...assertion, operationKey: id(n) }, label: "Wine", status });
const confirmed = { request: assertion, label: "Wine", status: "confirmed" as const, receipt };
const key = adviceStorageKey(scope);
function store(saved: AdviceDraft | string | null) {
  let raw = saved === null || typeof saved === "string" ? saved : JSON.stringify(saved), writes = 0;
  return { getItem: (k: string) => k === key ? raw : null, setItem: (_k: string, v: string) => { raw = v; writes++; }, put: (v: AdviceDraft) => { raw = JSON.stringify(v); }, get writes() { return writes; }, get draft() { return JSON.parse(raw!) as AdviceDraft; } };
}

describe("two versions of the same Discover work", () => {
  it("is no conflict when nothing readable is saved or both are the same", () => {
    for (const saved of [null, "corrupt", draft("Label A")]) expect(adviceConflict(draft("Label A"), store(saved))).toBeNull();
    expect(adviceConflict(draft("Label A"), null)).toBeNull();
  });
  it("keeps exactly the version that was chosen", () => {
    const storage = store(draft("Label B")), shown = adviceConflict(draft("Label A"), storage)!;
    expect(settleAdviceConflict(shown, "saved", storage)).toEqual(draft("Label B")); expect(storage.writes).toBe(0);
    expect(settleAdviceConflict(shown, "held", storage)).toEqual(draft("Label A")); expect(storage.draft).toEqual(draft("Label A"));
  });
  it("replaces nothing when the saved version moved on after it was shown", () => {
    const storage = store(draft("Label B")), shown = adviceConflict(draft("Label A"), storage)!;
    storage.put(draft("Label C"));
    for (const choice of ["saved", "held"] as const) expect(settleAdviceConflict(shown, choice, storage)).toBeNull();
    expect(storage.draft).toEqual(draft("Label C"));
  });
  it.each(["saved", "held"] as const)("carries an unanswered send from either side into the %s version", choice => {
    const typed = choice === "saved" ? "Label B" : "Label A";
    for (const [held, saved] of [[sent(70), null], [null, sent(70)], [sent(70), sent(71, "rejected")], [sent(71, "rejected"), sent(70)]] as const) {
      const storage = store(draft("Label B", saved)), shown = adviceConflict(draft("Label A", held), storage)!;
      expect(settleAdviceConflict(shown, choice, storage)).toEqual(draft(typed, sent(70)));
      expect(storage.draft).toEqual(draft(typed, sent(70)));
    }
  });
  it("takes the saved answer when both sides hold the same send", () => {
    const storage = store(draft("Label B", confirmed)), shown = adviceConflict(draft("Label A", { ...confirmed, status: "uncertain", receipt: undefined }), storage)!;
    expect(settleAdviceConflict(shown, "held", storage)).toEqual(draft("Label A", confirmed));
  });
  it("offers no choice while both sides hold different unanswered sends", () => {
    const storage = store(draft("Label B", sent(71))), shown = adviceConflict(draft("Label A", sent(70)), storage)!;
    expect(shown.bothUnanswered).toBe(true);
    for (const choice of ["saved", "held"] as const) expect(settleAdviceConflict(shown, choice, storage)).toBeNull();
    expect(storage.writes).toBe(0);
  });
});

describe("a saved copy that can't be read", () => {
  /** A browser that refuses to replace the draft itself, or doesn't really keep it. */
  function browser(raw: string, broken: "throws" | "ignores" | null) {
    const all = new Map([[key, raw]]);
    return { all, getItem: (k: string) => all.get(k) ?? null, removeItem: (k: string) => { all.delete(k); }, setItem: (k: string, v: string) => { if (k !== key || !broken) all.set(k, v); else if (broken === "throws") throw new Error("full"); } };
  }
  it.each(["throws", "ignores"] as const)("leaves no spare copy when the browser %s the replacement", broken => {
    const storage = browser("{not a draft", broken); expect(replaceUnreadable(draft("Label A"), "{not a draft", storage)).toBeNull(); expect([...storage.all]).toEqual([[key, "{not a draft"]]);
  });
  it("keeps the spare copy when it was replaced", () => {
    const storage = browser("{not a draft", null); expect(replaceUnreadable(draft("Label A"), "{not a draft", storage)).toEqual(draft("Label A")); expect([...storage.all.values()]).toContain("{not a draft"); expect(storage.all.size).toBe(2);
  });
  it("is removed only while it is what the person was told about, and never when it can be read", () => {
    const storage = browser("{not a draft", null); expect(discardUnreadable(scope, "{other", storage)).toBe(false); expect(storage.all.size).toBe(1);
    expect(discardUnreadable(scope, "{not a draft", storage)).toBe(true); expect(storage.all.size).toBe(0);
    const readable = JSON.stringify(draft("Label B")), good = browser(readable, null); expect(discardUnreadable(scope, readable, good)).toBe(false); expect(good.all.get(key)).toBe(readable);
  });
});
