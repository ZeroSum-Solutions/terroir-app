import { z } from "zod";
import { correctionSubmissionSchema, historyRowSchema, matchingCorrection, operationResultViewSchema } from "./history";
import { receivingScopeSchema, reviewedPackageSchema, receivingStorage, scopeStorageKey, type DraftStorage, type ReceivingScope } from "./review-draft";
export const correctionDraftSchema = z.strictObject({ row: historyRowSchema, mode: z.enum(["reverse", "replace"]), reason: z.string().max(1000), sourceRef: z.string().max(400),
  packageCount: z.string().max(10), candidate: reviewedPackageSchema.nullable() });
const journalSchema = z.strictObject({ submission: correctionSubmissionSchema, canonicalSubmission: z.string(), label: historyRowSchema, replacementLabel: reviewedPackageSchema.nullable().optional(),
  status: z.enum(["uncertain", "rejected", "confirmed"]), result: operationResultViewSchema.optional() }).superRefine((value, context) => {
  if (JSON.stringify(value.submission) !== value.canonicalSubmission || value.submission.receiptId !== value.label.receiptId
    || (value.submission.mode === "replace" && (!value.replacementLabel
      || value.replacementLabel.approvalId !== value.submission.replacement.approvalId
      || value.replacementLabel.packageId !== value.submission.replacement.packageId
      || value.replacementLabel.volumeMl !== value.submission.replacement.packageVolumeMl))
    || (value.status === "confirmed" && !matchingCorrection(value.submission, value.result))) context.addIssue({ code: "custom", message: "correction_journal_mismatch" });
});
export const correctionStateSchema = z.strictObject({ version: z.literal(1), scope: receivingScopeSchema,
  draft: correctionDraftSchema.nullable(), journal: journalSchema.nullable() }).superRefine((value, context) => {
  if (value.draft && (value.draft.row.businessId !== value.scope.businessId || value.draft.row.venueId !== value.scope.venueId)
    || value.journal && (value.journal.submission.expectedActorUserId !== value.scope.actorUserId
      || value.journal.label.businessId !== value.scope.businessId || value.journal.label.venueId !== value.scope.venueId)) context.addIssue({ code: "custom", message: "correction_scope_mismatch" });
});
export type CorrectionState = z.infer<typeof correctionStateSchema>;
export function readCorrectionState(scope: ReceivingScope, storage = receivingStorage()): CorrectionState {
  if (!storage) throw new Error("storage_unavailable"); const raw = storage.getItem(scopeStorageKey(scope, "correction"));
  const value = raw ? correctionStateSchema.parse(JSON.parse(raw)) : { version: 1 as const, scope, draft: null, journal: null };
  if (JSON.stringify(value.scope) !== JSON.stringify(receivingScopeSchema.parse(scope))) throw new Error("scope_mismatch"); return value;
}
function sameAttempt(a:CorrectionState["journal"],b:CorrectionState["journal"]){return a===null&&b===null||!!a&&!!b&&a.canonicalSubmission===b.canonicalSubmission&&JSON.stringify(a.label)===JSON.stringify(b.label)&&JSON.stringify(a.replacementLabel)===JSON.stringify(b.replacementLabel);}
function sameJournal(a:CorrectionState["journal"],b:CorrectionState["journal"]){return sameAttempt(a,b)&&(!a||!!b&&a.status===b.status&&JSON.stringify(a.result)===JSON.stringify(b.result));}
function writeCorrectionState(next:CorrectionState,storage:DraftStorage|null):CorrectionState|null{if(!storage)return null;const value=correctionStateSchema.parse(next);const raw=JSON.stringify(value);const key=scopeStorageKey(value.scope,"correction");storage.setItem(key,raw);return storage.getItem(key)===raw?readCorrectionState(value.scope,storage):null;}
const sameDraft = (a: CorrectionState["draft"], b: CorrectionState["draft"]) => JSON.stringify(correctionDraftSchema.nullable().parse(a)) === JSON.stringify(correctionDraftSchema.nullable().parse(b));
/** Editable fields preserve the fresh journal; begin, settle and clear use separate transitions. `known` is the draft this
 * window last read or saved: when another window has changed it since, nothing is written over that. */
export function saveCorrectionState(next: CorrectionState, storage: DraftStorage | null = receivingStorage(), known?: CorrectionState["draft"]): boolean {
  if (!storage) return false;
  try { const value = correctionStateSchema.parse(next); const current = readCorrectionState(value.scope, storage);
    if(!sameAttempt(current.journal,value.journal))return false;
    if(known!==undefined&&!sameDraft(current.draft,known))return false;
    return !!writeCorrectionState({...value,journal:current.journal},storage);
  } catch { return false; }
}
export function beginCorrectionOperation(next:CorrectionState,expectedJournal:CorrectionState["journal"],storage=receivingStorage(),known?:CorrectionState["draft"]):CorrectionState|null{try{const value=correctionStateSchema.parse(next);if(value.journal?.status!=="uncertain")return null;const current=readCorrectionState(value.scope,storage);if(!sameJournal(current.journal,expectedJournal))return null;if(sameAttempt(current.journal,value.journal))return current;if(known!==undefined&&!sameDraft(current.draft,known))return null;if(current.journal?.status==="uncertain"||current.journal?.submission.operationKey===value.journal.submission.operationKey)return null;return writeCorrectionState(value,storage);}catch{return null;}}
export function advanceCorrectionOutcome(scope:ReceivingScope,submission:NonNullable<CorrectionState["journal"]>["submission"],outcome:{status:"uncertain"|"rejected"|"confirmed";result?:z.infer<typeof operationResultViewSchema>},storage=receivingStorage()):CorrectionState|null{try{const current=readCorrectionState(scope,storage);if(!current.journal||current.journal.canonicalSubmission!==JSON.stringify(correctionSubmissionSchema.parse(submission)))return null;if(current.journal.status!=="uncertain")return current;return writeCorrectionState({...current,journal:{...current.journal,status:outcome.status,...(outcome.status==="confirmed"?{result:outcome.result}:{})}},storage);}catch{return null;}}
export function clearCorrectionOperation(scope:ReceivingScope,expectedJournal:NonNullable<CorrectionState["journal"]>,draft?:CorrectionState["draft"],storage=receivingStorage(),known?:CorrectionState["draft"]):CorrectionState|null{try{const current=readCorrectionState(scope,storage);if(!current.journal||current.journal.status==="uncertain"||!sameJournal(current.journal,expectedJournal)||known!==undefined&&!sameDraft(current.draft,known))return null;return writeCorrectionState({...current,draft:draft===undefined?current.draft:draft,journal:null},storage);}catch{return null;}}
