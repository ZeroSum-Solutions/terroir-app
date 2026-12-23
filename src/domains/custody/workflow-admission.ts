import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import { canonicalPhysicalRequest, physicalRequestSchema, type PhysicalRequest } from "./physical-request";
import { decodePhysicalJournal, physicalRecoveryKey } from "./physical-recovery";
import { decodeServiceForm, serviceFormKey, serviceFormMeaningful, MAX_SERVICE_FORM_BYTES, type ServiceForm } from "./service-form";
import { decodeVenuePlaceRecovery, venuePlaceRecoveryKey, venuePlaceDraftDirty, venuePlaceSha256 } from "./venue-place-recovery";
import { canonicalVenuePlaceRequest, venuePlaceRequestSchema, type VenuePlaceRequest } from "./venue-place-contract";
export type AdmissionStorage = Pick<Storage, "getItem">;
export type LocalServiceWork = { form: ServiceForm | null; failedSave: boolean };
export type AdmissionFrame = LocalServiceWork & { actorUserId: string; scope: CustodyScope; generation: number; editorRevision: number } &
  ({ workflow: "service"; request: PhysicalRequest; formsRaw: string | null } | { workflow: "placement"; request: VenuePlaceRequest });
type Basis = { workflow: "service" | "placement"; actorUserId: string; scope: CustodyScope; generation: number; editorRevision: number; body: string; targets: string; keys: Record<Key, string>; raw: Record<Key, string | null>; digestVerified: boolean };
type Key = "forms" | "service" | "placement";
export type WorkflowAdmission = Readonly<{ readonly admission: unique symbol }>;
const minted = new WeakMap<object, Basis>();
const fields: Key[] = ["forms", "service", "placement"];
function frame(value: AdmissionFrame) {
  custodyId.parse(value.actorUserId); custodyScopeSchema.parse(value.scope);
  if (!Number.isSafeInteger(value.generation) || !Number.isSafeInteger(value.editorRevision) || value.generation < 0 || value.editorRevision < 0 || value.failedSave) throw new Error("workflow_local_unavailable");
  const request = value.workflow === "service" ? physicalRequestSchema.parse(value.request) : venuePlaceRequestSchema.parse(value.request);
  if (request.actorUserId !== value.actorUserId || !sameScope(request.scope, value.scope)) throw new Error("workflow_context_changed");
  let body: string, targets: string[];
  if (value.workflow === "service") {
    const r = request as PhysicalRequest;
    if (r.action === "begin_count" || r.action === "count") throw new Error("service_workflow_required");
    body = canonicalPhysicalRequest(r); targets = r.action === "materialize" ? [r.command.lotId] : r.action === "comp" ? [r.command.bottleId, r.command.pourEventId] : [r.command.bottleId, r.command.lotId];
  } else {
    const r = request as VenuePlaceRequest; body = canonicalVenuePlaceRequest(r);
    targets = r.command.kind === "create" ? [r.command.placeId, r.command.parentId] : [r.command.bottleId, r.command.lotId, r.command.sourcePlaceId, r.command.destinationPlaceId];
  }
  if (body.length > 128 * 1024) throw new Error("workflow_request_oversized");
  return { body, targets: JSON.stringify(targets) };
}
function read(storage: AdmissionStorage | null, keys: Record<Key, string>) {
  if (!storage) throw new Error("workflow_storage_unavailable");
  const raw = Object.fromEntries(fields.map(name => {
    const value = storage.getItem(keys[name]);
    if (value !== null && (value.length > MAX_SERVICE_FORM_BYTES || new TextEncoder().encode(value).length > MAX_SERVICE_FORM_BYTES)) throw new Error("workflow_recovery_oversized");
    return [name, value];
  })) as Record<Key, string | null>;
  return raw;
}
function same(a: Record<Key, string | null>, b: Record<Key, string | null>) { return fields.every(key => a[key] === b[key]); }
function predicates(raw: Record<Key, string | null>, value: AdmissionFrame) {
  const storedForms = decodeServiceForm(raw.forms, value.actorUserId, value.scope);
  const local = value.form === null ? null : decodeServiceForm(JSON.stringify(value.form), value.actorUserId, value.scope);
  const service = decodePhysicalJournal(raw.service, value.actorUserId, value.scope, "service");
  const placement = decodeVenuePlaceRecovery(raw.placement, value.actorUserId, value.scope);
  if (value.workflow === "placement") {
    if ([storedForms, local].some(form => form && Object.values(form.forms).some(serviceFormMeaningful)) || service && service.status !== "confirmed") throw new Error("service_work_unresolved");
  } else if (venuePlaceDraftDirty(placement.draft) || placement.journal?.status === "uncertain") throw new Error("placement_work_unresolved");
  return { service, placement };
}
/** Storage is retained-work evidence. It never grants authorization. */
export function captureWorkflowAdmission(storage: AdmissionStorage | null, value: AdmissionFrame): WorkflowAdmission {
  const parsed = frame(value), keys = { forms: serviceFormKey(value.actorUserId, value.scope), service: physicalRecoveryKey(value.actorUserId, value.scope, "service"), placement: venuePlaceRecoveryKey(value.actorUserId, value.scope) };
  const raw = read(storage, keys);
  if (value.workflow === "service" && value.formsRaw !== raw.forms) throw new Error("service_form_basis_changed");
  predicates(raw, value);
  if (!same(raw, read(storage, keys))) throw new Error("workflow_changed_during_capture");
  const token = Object.freeze({}) as WorkflowAdmission;
  minted.set(token, { workflow: value.workflow, actorUserId: value.actorUserId, scope: Object.freeze({ ...value.scope }), generation: value.generation, editorRevision: value.editorRevision, ...parsed, keys, raw, digestVerified: decodeVenuePlaceRecovery(raw.placement, value.actorUserId, value.scope).journal === null });
  return token;
}
/** Verify the originally captured placement digest, never a later adopted record. */
export async function verifyWorkflowAdmissionDigests(token: WorkflowAdmission): Promise<void> {
  const basis = minted.get(token); if (!basis) throw new Error("workflow_basis_required");
  const journal = decodeVenuePlaceRecovery(basis.raw.placement, basis.actorUserId, basis.scope).journal;
  if (journal && await venuePlaceSha256(canonicalVenuePlaceRequest(journal.request)) !== journal.requestSha256) throw new Error("workflow_placement_digest_mismatch");
  basis.digestVerified = true;
}
/** Last synchronous observations, followed immediately by the caller's fetch. */
export function assertWorkflowAdmissionCurrent(token: WorkflowAdmission, storage: AdmissionStorage | null, value: AdmissionFrame, ownPendingRaw: string) {
  const basis = minted.get(token), parsed = frame(value);
  if (!basis || !basis.digestVerified || basis.workflow !== value.workflow || basis.actorUserId !== value.actorUserId || !sameScope(basis.scope, value.scope) || basis.generation !== value.generation || basis.editorRevision !== value.editorRevision || basis.body !== parsed.body || basis.targets !== parsed.targets) throw new Error("workflow_editor_changed");
  const expected = { ...basis.raw, [basis.workflow === "service" ? "service" : "placement"]: ownPendingRaw };
  if (value.workflow === "service" && value.formsRaw !== basis.raw.forms) throw new Error("service_form_basis_changed");
  const current = read(storage, basis.keys);
  if (!same(current, expected)) throw new Error("workflow_counterpart_changed");
  const decoded = predicates(current, value);
  const own = value.workflow === "service" ? decoded.service?.status === "uncertain" && decoded.service.canonicalRequest === basis.body
    : decoded.placement.journal?.status === "uncertain" && canonicalVenuePlaceRequest(decoded.placement.journal.request) === basis.body;
  if (!own) throw new Error("workflow_own_pending_mismatch");
  if (!same(read(storage, basis.keys), expected)) throw new Error("workflow_changed_during_validation");
}
