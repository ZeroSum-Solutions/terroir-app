import { describe, expect, it } from "vitest";
import { captureWorkflowAdmission, assertWorkflowAdmissionCurrent, verifyWorkflowAdmissionDigests, type AdmissionFrame } from "./workflow-admission";
import { user, scope, bottle, id, createRequest, receipt } from "./venue-place.fixtures.test-helper";
import { createServiceCommand, canonicalServicePayload, previewServiceCommand } from "./physical-command";
import { canonicalPhysicalRequest, type PhysicalRequest } from "./physical-request";
import { createDisposalCommand, createPourCompCommand } from "./write-off";
import { physicalRecoveryKey } from "./physical-recovery";
import { serviceFormKey, type ServiceForm, MAX_SERVICE_FORM_BYTES } from "./service-form";
import { venuePlaceRecoveryKey, emptyVenuePlaceDraft, venuePlaceSha256 } from "./venue-place-recovery";
const open = { ...bottle, status: "open" as const, remainingMl: 500 };
const command = createServiceCommand(open, scope, { operationKey: id(80), kind: "pour", amountMl: 100 });
const request: PhysicalRequest = { version: 1, actorUserId: user, scope, operationKey: id(80), action: "service", command };
const keys = { forms: serviceFormKey(user, scope), service: physicalRecoveryKey(user, scope, "service"), placement: venuePlaceRecoveryKey(user, scope) };
const form = (b = open): ServiceForm => ({ version: 1, actorUserId: user, scope, selectedId: b.bottleId, forms: { [b.bottleId]: { bottle: b, action: "pour", amount: "100", reason: "", preservationMethod: "none", sameBottlePresent: false } } });
function store() {
  const values = new Map<string, string>(), reads: string[] = [];
  return { values, reads, getItem(key: string) { reads.push(key); return values.get(key) ?? null; }, get length(): never { throw new Error("Enumeration forbidden"); }, key(): never { throw new Error("Enumeration forbidden"); } };
}
function frame(workflow: "service" | "placement"): AdmissionFrame {
  const base = { actorUserId: user, scope, generation: 1, editorRevision: 2, form: null, failedSave: false };
  return workflow === "service" ? { ...base, workflow, request, formsRaw: null } : { ...base, workflow, request: createRequest };
}
const pending = () => JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain" });
async function placement(status: "uncertain" | "confirmed" = "uncertain", dirty = true) {
  return JSON.stringify({ version: 1, actorUserId: user, scope, draft: dirty ? { ...emptyVenuePlaceDraft(), name: "New bin" } : emptyVenuePlaceDraft(), journal: { request: createRequest, requestSha256: await venuePlaceSha256(JSON.stringify(createRequest)), status, ...(status === "confirmed" ? { receipt: receipt() } : {}) } });
}
describe("fixed three-key cross-workflow admission", () => {
  it("permits an unchanged exact retry with its same-target form and never scans foreign scope", () => {
    const s = store(), value = { ...frame("service"), form: form(), formsRaw: JSON.stringify(form()) } as AdmissionFrame;
    s.values.set(keys.forms, JSON.stringify(form())); s.values.set(keys.service, pending()); s.values.set(serviceFormKey(id(99), scope), "malformed foreign bytes");
    const token = captureWorkflowAdmission(s, value);
    assertWorkflowAdmissionCurrent(token, s, value, pending());
    expect(new Set(s.reads)).toEqual(new Set(Object.values(keys)));
  });
  it.each(["action", "amount", "reason", "sameBottlePresent", "preservationMethod"] as const)("blocks every meaningful stored/in-memory form field: %s", field => {
    const f = form({ ...open, bottleId: id(999) }), row = f.forms[id(999)];
    Object.assign(row, { action: "", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none", [field]: field === "sameBottlePresent" ? true : field === "preservationMethod" ? "argon" : field === "action" ? "pour" : "unparsed" });
    const s = store(); s.values.set(keys.forms, JSON.stringify(f));
    expect(() => captureWorkflowAdmission(s, frame("placement"))).toThrow();
    s.values.delete(keys.forms);
    expect(() => captureWorkflowAdmission(s, { ...frame("placement"), form: f })).toThrow();
  });
  it.each(["prepared", "uncertain", "stale", "conflict"])("blocks a retained service %s journal even without a visible form", status => {
    const s = store(); s.values.set(keys.service, JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status }));
    expect(() => captureWorkflowAdmission(s, frame("placement"))).toThrow();
  });
  it("accepts a valid confirmed service receipt but rejects a canned/mismatching one", () => {
    const s = store(), good = { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, eventId: id(85), canonicalPayload: canonicalServicePayload(command), replayed: false, postState: previewServiceCommand(command, open, scope) };
    s.values.set(keys.service, JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "confirmed", receipt: good }));
    expect(() => captureWorkflowAdmission(s, frame("placement"))).not.toThrow();
    s.values.set(keys.service, JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "confirmed", receipt: { passed: true } }));
    expect(() => captureWorkflowAdmission(s, frame("placement"))).toThrow();
  });
  it("blocks dirty or uncertain placement before service, including a confirmed but still meaningful draft", async () => {
    const s = store();
    for (const raw of [await placement(), await placement("confirmed")]) {
      s.values.set(keys.placement, raw); expect(() => captureWorkflowAdmission(s, frame("service"))).toThrow();
    }
    s.values.set(keys.placement, await placement("confirmed", false)); expect(() => captureWorkflowAdmission(s, frame("service"))).not.toThrow();
  });
  it("requires the actual digest of a clean confirmed placement before service admission", async () => {
    const s = store(), value = frame("service"); s.values.set(keys.placement, await placement("confirmed", false));
    const valid = captureWorkflowAdmission(s, value); s.values.set(keys.service, pending());
    expect(() => assertWorkflowAdmissionCurrent(valid, s, value, pending())).toThrow();
    await verifyWorkflowAdmissionDigests(valid); assertWorkflowAdmissionCurrent(valid, s, value, pending());
    const corrupt = JSON.parse(s.values.get(keys.placement)!); corrupt.journal.requestSha256 = "f".repeat(64); s.values.set(keys.placement, JSON.stringify(corrupt));
    const invalid = captureWorkflowAdmission(s, value);
    await expect(verifyWorkflowAdmissionDigests(invalid)).rejects.toThrow("digest");
    expect(() => assertWorkflowAdmissionCurrent(invalid, s, value, pending())).toThrow();
  });
  it("blocks missing storage, failed local save, empty/corrupt/oversized bytes and malformed scope", () => {
    expect(() => captureWorkflowAdmission(null, frame("service"))).toThrow();
    expect(() => captureWorkflowAdmission(store(), { ...frame("placement"), failedSave: true })).toThrow();
    for (const key of Object.values(keys)) for (const raw of ["", "{", "x".repeat(MAX_SERVICE_FORM_BYTES + 1), JSON.stringify({ version: 1, scope: { ...scope, venueId: id(999) } })]) {
      const s = store(); s.values.set(key, raw); expect(() => captureWorkflowAdmission(s, frame("service"))).toThrow();
    }
  });
  it("refuses counterpart absence-to-presence changes during async preparation without recapture", async () => {
    const s = store(), value = frame("service"), token = captureWorkflowAdmission(s, value);
    s.values.set(keys.service, pending()); s.values.set(keys.placement, await placement());
    expect(() => assertWorkflowAdmissionCurrent(token, s, value, pending())).toThrow();
    expect(s.values.get(keys.service)).toBe(pending());
  });
  it("blocks B's absent-from-loaded-stock form after capture while preserving the own uncertain placement", async () => {
    const s = store(), value = frame("placement"), token = captureWorkflowAdmission(s, value), own = await placement();
    s.values.set(keys.placement, own); const other = JSON.stringify(form({ ...open, bottleId: id(999) })); s.values.set(keys.forms, other);
    expect(() => assertWorkflowAdmissionCurrent(token, s, value, own)).toThrow();
    expect(s.values.get(keys.placement)).toBe(own); expect(s.values.get(keys.forms)).toBe(other);
  });
  it("detects changes during capture and final reread without enumeration", () => {
    const s = store(); let formsReads = 0;
    const racing = { getItem(key: string) { if (key === keys.forms && ++formsReads === 2) s.values.set(key, JSON.stringify(form())); return s.getItem(key); } };
    expect(() => captureWorkflowAdmission(racing, frame("placement"))).toThrow();
    s.values.clear(); formsReads = 0;
    const value = frame("service"), token = captureWorkflowAdmission(s, value); s.values.set(keys.service, pending());
    expect(() => assertWorkflowAdmissionCurrent(token, racing, value, pending())).toThrow();
  });
  it("rejects changed local revision, A-B-A generation, request body/target and forged bases", () => {
    const s = store(), value = frame("service"), token = captureWorkflowAdmission(s, value); s.values.set(keys.service, pending());
    for (const change of [{ generation: 3 }, { editorRevision: 3 }, { request: { ...request, operationKey: id(98) } }]) expect(() => assertWorkflowAdmissionCurrent(token, s, { ...value, ...change } as AdmissionFrame, pending())).toThrow();
    expect(() => assertWorkflowAdmissionCurrent({} as typeof token, s, value, pending())).toThrow();
  });
  it("requires the intentionally retained own journal to match this exact immutable command", () => {
    const s = store(), value = frame("service"), token = captureWorkflowAdmission(s, value);
    const changed = { ...request, operationKey: id(97), command: { ...command, operationKey: id(97) } };
    const wrong = JSON.stringify({ version: 1, request: changed, canonicalRequest: canonicalPhysicalRequest(changed), status: "uncertain" });
    s.values.set(keys.service, wrong);
    expect(() => assertWorkflowAdmissionCurrent(token, s, value, wrong)).toThrow("own_pending");
  });
  it("binds a write-off to its bottle and lot, and a comp to its bottle and pour", () => {
    const writeOff = createDisposalCommand(open, scope, { operationKey: id(80), kind: "write_off", reason: "broken", note: null });
    const comp = createPourCompCommand({ eventId: id(81), bottleId: open.bottleId, kind: "pour", before: { ...open, remainingMl: 600 }, after: open }, scope, { operationKey: id(80), reason: "guest", note: null });
    for (const own of [{ ...request, action: "write_off", command: writeOff }, { ...request, action: "comp", command: comp }] as PhysicalRequest[]) {
      const s = store(), value = { ...frame("service"), request: own } as AdmissionFrame, token = captureWorkflowAdmission(s, value);
      const raw = JSON.stringify({ version: 1, request: own, canonicalRequest: canonicalPhysicalRequest(own), status: "uncertain" });
      s.values.set(keys.service, raw);
      expect(() => assertWorkflowAdmissionCurrent(token, s, value, raw)).not.toThrow();
      expect(() => assertWorkflowAdmissionCurrent(token, s, frame("service"), raw)).toThrow();
    }
  });
  it("fails closed on storage read exceptions both before preparation and in final validation", () => {
    const unavailable = { getItem(): never { throw new Error("Storage access denied"); } };
    expect(() => captureWorkflowAdmission(unavailable, frame("placement"))).toThrow();
    const s = store(), value = frame("service"), token = captureWorkflowAdmission(s, value);
    expect(() => assertWorkflowAdmissionCurrent(token, unavailable, value, pending())).toThrow();
  });
  it("does not forgive an already replaced active service-form basis at capture", () => {
    const s = store(); s.values.set(keys.forms, JSON.stringify(form()));
    expect(() => captureWorkflowAdmission(s, frame("service"))).toThrow();
  });
});
