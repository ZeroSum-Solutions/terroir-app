import { z } from "zod";
import { countLotTargetKey, type CountForm } from "@/domains/custody/count-form";
import { custodyId, custodyScopeSchema } from "@/domains/custody/contract";
import { savingRoom } from "@/domains/custody/count-storage-room";
import type { RecoveryStorage } from "@/domains/custody/physical-recovery";

/** Names used when a saved count has no display name for a line. */
export const OPEN = "Open bottle", SEALED = "Sealed bottles", PLACE = "Place not named";
export type CountLine = { key: string; id: string; kind: "bottle" | "lot"; locationId: string; location: string;
  wine: string; value: string; expected: number; max: number; valid: boolean; reviewed: boolean; difference: number | null;
  /** More text a search matches, such as the ids of every delivery behind a grouped line. */
  search?: string;
  /** Set when the saved numbers behind a grouped line change stock per delivery in a way its total doesn't show. */
  uneven?: boolean;
  /** A sealed wine Terroir expects none of here: listed last at its place, on screen and in the walk. */
  nothingExpected?: boolean };
/** Recording this line would change stock, also when the changes to its deliveries cancel out. */
export const lineDiffers = (line: CountLine) => line.valid && (line.difference !== 0 || line.uneven === true);
export type CountReviews = Record<string, string>;
const reviewSchema = z.strictObject({ version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema,
  sessionId: custodyId, snapshot: z.string(), reviewed: z.record(z.string(), z.string().max(10)) });
export function countReviewKey(form: CountForm) {
  const s = form.session.scope;
  return `terroir:count-reviewed:v1:${form.actorUserId}:${s.actorId}:${s.tenantId}:${s.venueId}:${form.session.sessionId}`;
}
// This binds reviews to the immutable cutoff, exact identities and captured versions, not the current live stock.
function snapshot(form: CountForm) { return JSON.stringify(form.session); }
export type CountReviewSnapshot = Readonly<{key:string;raw:string|null;binding:string;reviewed:CountReviews}>;
const reviewTokens=new WeakSet<object>();
function reviewBinding(form:CountForm){return countReviewKey(form)+snapshot(form);}
function reviewToken(form:CountForm,raw:string|null,reviewed:CountReviews):CountReviewSnapshot{
 const token=Object.freeze({key:countReviewKey(form),raw,binding:reviewBinding(form),reviewed:Object.freeze({...reviewed})});reviewTokens.add(token);return token;
}
export function readCountReviewSnapshot(storage:RecoveryStorage|null,form:CountForm):CountReviewSnapshot{
 if(!storage)throw new Error("review_storage_unavailable");const raw=storage.getItem(countReviewKey(form));
 if(raw===null)return reviewToken(form,null,{});if(raw.length>512000)throw new Error("review_record_oversized");
 const value=reviewSchema.parse(JSON.parse(raw));
 if(value.actorUserId!==form.actorUserId||value.sessionId!==form.session.sessionId||JSON.stringify(value.scope)!==JSON.stringify(form.session.scope)||value.snapshot!==snapshot(form))throw new Error("review_snapshot_mismatch");
 const allowed=new Set(countLines(form,{}).map(line=>line.key));if(Object.keys(value.reviewed).some(key=>!allowed.has(key)))throw new Error("review_identity_mismatch");
 return reviewToken(form,raw,value.reviewed);
}
export function countReviewSnapshotCurrent(storage:RecoveryStorage|null,form:CountForm,token:CountReviewSnapshot,guard:()=>boolean=()=>true):boolean{
 if(guard()!==true)return false;if(!storage||!reviewTokens.has(token)||token.binding!==reviewBinding(form))return false;return storage.getItem(token.key)===token.raw;
}
/** One whole-record replacement; no per-line recovery clearing or adoption. */
export function clearCountReviewsAgainst(storage:RecoveryStorage|null,form:CountForm,expected:CountReviewSnapshot,guard:()=>boolean):CountReviewSnapshot{
 if(!storage||!reviewTokens.has(expected)||expected.binding!==reviewBinding(form))throw new Error("review_token_mismatch");
 const raw=JSON.stringify(reviewSchema.parse({version:1,actorUserId:form.actorUserId,scope:form.session.scope,sessionId:form.session.sessionId,snapshot:snapshot(form),reviewed:{}})),intended=reviewToken(form,raw,{});
 if(guard()!==true)throw new Error("review_generation_changed");if(storage.getItem(expected.key)!==expected.raw)throw new Error("review_record_changed");
 savingRoom(storage,form.actorUserId,form.session.scope,()=>storage.setItem(expected.key,raw));if(storage.getItem(expected.key)!==raw)throw new Error("review_not_retained");return intended;
}
export function readCountReviews(storage: RecoveryStorage | null, form: CountForm): CountReviews {return {...readCountReviewSnapshot(storage,form).reviewed};}
/** Fresh merge and synchronous readback keep an older rendered review map from erasing another tab's marks. Several keys are ticked in one write, or not at all. */
export function retainCountReviewSnapshot(storage: RecoveryStorage | null, form: CountForm, key: string | readonly string[], checked: boolean): CountReviewSnapshot {
  if (!storage) throw new Error("review_storage_unavailable");
  const previous = readCountReviews(storage, form);
  const lines = new Map(countLines(form, previous).map(line => [line.key, line])), keys = typeof key === "string" ? [key] : key;
  const reviewed = { ...previous };
  for (const item of keys) {
    const line = lines.get(item);
    if (!line || (checked && !line.valid)) throw new Error("invalid_review");
    if (checked) reviewed[item] = line.value; else delete reviewed[item];
  }
  const raw = JSON.stringify(reviewSchema.parse({ version: 1, actorUserId: form.actorUserId, scope: form.session.scope,
    sessionId: form.session.sessionId, snapshot: snapshot(form), reviewed }));
  const intended=reviewToken(form,raw,reviewed);
  savingRoom(storage, form.actorUserId, form.session.scope, () => storage.setItem(countReviewKey(form), raw));
  if (storage.getItem(countReviewKey(form)) !== raw) throw new Error("review_not_retained");
  return intended;
}
export function retainCountReview(storage:RecoveryStorage|null,form:CountForm,key:string,checked:boolean):CountReviews {
 return {...retainCountReviewSnapshot(storage,form,key,checked).reviewed};
}
export function assertCountReviewToken(form:CountForm,token:CountReviewSnapshot){
 if(!reviewTokens.has(token)||token.binding!==reviewBinding(form))throw new Error("review_token_mismatch");
}
export function countLines(form: CountForm, reviewed: CountReviews): CountLine[] {
  const finish = (line: Omit<CountLine, "valid" | "reviewed" | "difference">): CountLine => {
    const n = Number(line.value);
    const valid = /^[0-9]{1,10}$/.test(line.value) && Number.isSafeInteger(n) && n <= line.max;
    return { ...line, valid, reviewed: valid && reviewed[line.key] === line.value, difference: valid ? n - line.expected : null };
  };
  return [...form.session.bottles.map(b => {
    const display = form.session.display?.bottles.find(d => d.bottleId === b.bottleId);
    return finish({ key: `bottle:${b.bottleId}`, id: b.bottleId, kind: "bottle", locationId: "",
      location: display?.locationLabel ?? PLACE, wine: display?.wineName ?? OPEN,
      value: form.openTargets[b.bottleId] ?? "", expected: b.remainingMl, max: b.capturedCapacityMl });
  }), ...form.session.lots.map(l => {
    const display = form.session.display?.lots.find(d => d.lotId === l.lotId && d.custodyLocationId === l.custodyLocationId);
    return finish({ key: `lot:${l.lotId}:${l.custodyLocationId}`, id: l.lotId, kind: "lot", locationId: l.custodyLocationId,
      location: display?.locationLabel ?? PLACE, wine: display?.wineName ?? SEALED,
      value: form.sealedTargets[countLotTargetKey(l)] ?? "", expected: l.packageCount, max: 1000 });
  })];
}
export function countProgress(lines: CountLine[]) {
  const reviewed = lines.filter(line => line.reviewed).length;
  return { total: lines.length, reviewed, remaining: lines.length - reviewed,
    discrepancies: lines.filter(lineDiffers).length,
    invalid: lines.filter(line => !line.valid).length, complete: lines.length > 0 && reviewed === lines.length && lines.every(line => line.valid) };
}
export type CountView = "all" | "remaining" | "discrepancies";
/** A line without a usable number may differ too, so the differences view shows it. `keep` is the line being typed in: the view never takes it away. */
export function filterCountLines<T extends CountLine>(lines: readonly T[], query: string, location: string, view: CountView, keep: string | null = null): T[] {
  const normalized = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const q = normalized(query.trim());
  return lines.filter(line => (!location || line.location === location) && normalized(`${line.wine} ${line.location} ${line.id} ${line.search ?? ""}`).includes(q)
    && (view === "all" || line.key === keep || view === "remaining" && !line.reviewed || view === "discrepancies" && (!line.valid || lineDiffers(line))));
}
