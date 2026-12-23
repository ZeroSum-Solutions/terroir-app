import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { freshCountForm, type CountForm } from "@/domains/custody/count-form";
import { countLines, countProgress, countReviewKey, filterCountLines, readCountReviews, retainCountReview, readCountReviewSnapshot, clearCountReviewsAgainst, countReviewSnapshotCurrent } from "./count-progress";
const form = (): CountForm => freshCountForm(id(90), { version: 1, kind: "count_session", sessionId: id(50), operationKey: id(51),
  scope, cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [{ lotId: id(30), custodyLocationId: id(31), packageCount: 6, postingVersion: 2 }],
  display: { bottles: [{ bottleId: bottle.bottleId, locationLabel: "Bin A", wineName: "Cuvée" }], lots: [{ lotId: id(30), custodyLocationId: id(31), locationLabel: "Bin B", wineName: "Reserve" }] } });
function storage() { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } }; }
describe("explicit cutoff-bound count review", () => {
  it("does not treat prefilled expected counts as reviewed", () => {
    expect(countProgress(countLines(form(), {}))).toEqual({ total: 2, reviewed: 0, remaining: 2, discrepancies: 0, invalid: 0, complete: false });
  });
  it("binds exact physical ID and observed value; changed observations need review again", () => {
    const f = form(), s = storage(); const key = countLines(f, {})[0].key;
    const reviews = retainCountReview(s, f, key, true);
    expect(countProgress(countLines(f, reviews)).reviewed).toBe(1);
    const changed = { ...f, openTargets: { ...f.openTargets, [bottle.bottleId]: "300" } };
    expect(countProgress(countLines(changed, reviews))).toMatchObject({ reviewed: 0, discrepancies: 1, remaining: 2 });
    expect(readCountReviews(s, changed)).toEqual(reviews);
    expect(countProgress(countLines(changed, retainCountReview(s, changed, key, false))).reviewed).toBe(0);
  });
  it("fresh-merges another tab's marks instead of replacing them from an older render", () => {
    const f = form(), s = storage(), lines = countLines(f, {});
    retainCountReview(s, f, lines[0].key, true);
    const merged = retainCountReview(s, f, lines[1].key, true);
    expect(countProgress(countLines(f, merged)).complete).toBe(true);
    expect(readCountReviews(s, f)).toEqual(merged);
  });
  it("rejects foreign/corrupt/mismatched cutoff records and storage without readback", () => {
    const f = form(), s = storage(); const key = countLines(f, {})[0].key;
    retainCountReview(s, f, key, true);
    const raw = JSON.parse(s.getItem(countReviewKey(f))!);
    for (const patch of [{ actorUserId: id(99) }, { snapshot: "other cutoff" }, { reviewed: { "bottle:other": "1" } }]) {
      s.setItem(countReviewKey(f), JSON.stringify({ ...raw, ...patch })); expect(() => readCountReviews(s, f)).toThrow();
    }
    expect(() => retainCountReview({ getItem: () => null, setItem: () => {}, removeItem: () => {} }, f, key, true)).toThrow("review_not_retained");
    expect(() => readCountReviews(null, f)).toThrow();
    expect(readCountReviews(storage(), { ...f, session: { ...f.session, sessionId: id(52) } })).toEqual({});
  });
  it.each(["", "-1", "1.5", " 2", "9999999999", "751"])("rejects invalid ml %j and cannot mark it reviewed", value => {
    const f = form(); f.openTargets[bottle.bottleId] = value;
    const lines = countLines(f, {}); expect(lines[0].valid).toBe(false);
    expect(() => retainCountReview(storage(), f, lines[0].key, true)).toThrow("invalid_review");
    expect(countProgress(lines).complete).toBe(false);
  });
  it("filters only presentation; the canonical snapshot and all targets stay present", () => {
    const f = form(); f.sealedTargets[`${id(30)}:${id(31)}`] = "5";
    const before = JSON.stringify(f), lines = countLines(f, {});
    expect(filterCountLines(lines, "cuvee", "Bin A", "remaining").map(l => l.id)).toEqual([bottle.bottleId]);
    expect(filterCountLines(lines, "", "", "discrepancies").map(l => l.id)).toEqual([id(30)]);
    expect(JSON.stringify(f)).toBe(before); expect(f.session.lots).toHaveLength(1);
  });
  it("keeps a line without a number among the differences, and the line being typed in under every view", () => {
    const f = form(), key = `lot:${id(30)}:${id(31)}`; f.sealedTargets[`${id(30)}:${id(31)}`] = "";
    expect(filterCountLines(countLines(f, {}), "", "", "discrepancies").map(l => l.key)).toEqual([key]);
    f.sealedTargets[`${id(30)}:${id(31)}`] = String(f.session.lots[0].packageCount);
    const same = countLines(f, {}); expect(filterCountLines(same, "", "", "discrepancies")).toEqual([]);
    expect(filterCountLines(same, "", "", "discrepancies", key).map(l => l.key)).toEqual([key]);
    expect(filterCountLines(same, "no such wine", "", "discrepancies", key)).toEqual([]);
  });
});

describe("whole count-review invalidation",()=>{
 it.each([1,2] as const)("v%s clears every bottle and sealed review in one immutable intended-token write",version=>{
  const original=form(),f={...original,session:{...original.session,version}} as CountForm,s=storage();for(const line of countLines(f,{}))retainCountReview(s,f,line.key,true);
  const before=readCountReviewSnapshot(s,f),writes:string[]=[],adapter={...s,setItem:(key:string,raw:string)=>{writes.push(key);s.setItem(key,raw);}};
  const empty=clearCountReviewsAgainst(adapter,f,before,()=>true);expect(writes).toEqual([countReviewKey(f)]);expect(empty.reviewed).toEqual({});expect(Object.isFrozen(empty)).toBe(true);expect(Object.isFrozen(empty.reviewed)).toBe(true);expect(readCountReviews(s,f)).toEqual({});expect(countReviewSnapshotCurrent(s,f,empty)).toBe(true);
 });
 it.each(["format","state","corrupt","remove","readfail"] as const)("rejects%s at consuming review read without adopting or writing",mode=>{
  const f=form(),s=storage();for(const line of countLines(f,{}))retainCountReview(s,f,line.key,true);const expected=readCountReviewSnapshot(s,f),raw=expected.raw!,key=countReviewKey(f);let writes=0;
  const changed=mode==="format"?raw+"\n":mode==="state"?JSON.stringify({...JSON.parse(raw),reviewed:{}}):mode==="corrupt"?"{bad":null;
  const adapter={...s,getItem:(k:string)=>{if(k===key){if(mode==="readfail")throw new Error("read refused");if(changed===null)s.removeItem(k);else s.setItem(k,changed);}return s.getItem(k);},setItem:()=>{writes++;}};
  expect(()=>clearCountReviewsAgainst(adapter,f,expected,()=>true)).toThrow();expect(writes).toBe(0);expect(s.getItem(key)).toBe(mode==="readfail"?raw:changed);
 });
 it("leaves durable reviews empty after readback refusal and never reads obsolete generations",()=>{
  const f=form(),s=storage();for(const line of countLines(f,{}))retainCountReview(s,f,line.key,true);const token=readCountReviewSnapshot(s,f);let written=false;
  expect(()=>clearCountReviewsAgainst({...s,setItem:(key,raw)=>{s.setItem(key,raw);written=true;},getItem:key=>{if(written)throw new Error("readback refused");return s.getItem(key);}},f,token,()=>true)).toThrow();expect(readCountReviews(s,f)).toEqual({});
  let reads=0;expect(()=>clearCountReviewsAgainst({...s,getItem:()=>{reads++;throw new Error("old identity");}},f,token,()=>false)).toThrow();expect(reads).toBe(0);
 });
});
