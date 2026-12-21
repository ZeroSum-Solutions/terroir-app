"use client";
import {requestWorkspaceNavigation} from "@/lib/pilot/navigation-events";

import Link from "next/link";
import { VenuePlacesPanel } from "./venue-places-panel";
import { AvailabilityPanel } from "./availability-panel";
import { VenueWineView } from "./venue-wine-view";
import { InventoryExportControl } from "./inventory-export-control";
import { HistoricalBottleBrowser } from "./historical-bottle-browser";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { BottleHistory } from "./bottle-history";
import { sameScope } from "@/domains/custody/contract";
import { captureWorkflowAdmission, assertWorkflowAdmissionCurrent, verifyWorkflowAdmissionDigests } from "@/domains/custody/workflow-admission";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { BottleGauge } from "./bottle-gauge";
import styles from "./pilot-flow.module.css";
import { useEffect, useRef, useState } from "react";
import { useServiceEditor } from "./use-service-editor";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createServiceCommand, type ServiceCommandInput } from "@/domains/custody/physical-command";
import { serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { StockWorkspaceLoader } from "./stock-workspace";
import { OperationRecovery } from "./operation-recovery";
import { scopeQuery, type VenueSelection } from "./physical-client-api";
import { operationStorage, usePhysicalOperation } from "./use-physical-operation";

const INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function ServiceClient({ initialScope }: { initialScope?: VenueSelection }) {
  return <StockWorkspaceLoader initialScope={initialScope} preserveOnRefresh>{(data, refresh, readState) => <ServiceWorkspace data={data} refresh={refresh} readState={readState} />}</StockWorkspaceLoader>;
}
function ServiceWorkspace({ data, refresh, readState }: { data: StockWorkspace; refresh: () => void; readState: AvailabilityReadState }) {
  const { actorUserId, scope: { actorId, tenantId, venueId } } = data;
  const [query, setQuery] = useState("");
  const [placementDirty, setPlacementDirty] = useState(true);
  const editor = useServiceEditor(actorUserId, data.scope);
  const form = editor.form, storageBlocked = !editor.ready;
  const selectedId = form.selectedId;
  const draft = selectedId ? form.forms[selectedId] : undefined;
  const action = draft?.action ?? "";
  const amount = draft?.amount ?? "";
  const reason = draft?.reason ?? "";
  const sameBottlePresent = draft?.sameBottlePresent ?? false;
  const [formNotice, setFormNotice] = useState<{ message: string; tone: "risk" | "retained" }>({ message: "", tone: "retained" });
  const submittingRef = useRef(false);
  // A confirmed request never replaces the aggregate forms record. Another
  // visible window may have added a different form while its ACK was pending.
  const operation = usePhysicalOperation(data, "service", () => refresh());
  const selected = data.bottles.find(({ bottle }) => bottle.bottleId === selectedId);
  const dirty = draft ? serviceFormMeaningful(draft) : false;
  const anyServiceDraft = Object.values(form.forms).some(serviceFormMeaningful);
  const baseLocked = operation.pending || operation.busy || operation.blocked || storageBlocked || readState !== "current";
  const locked = baseLocked || placementDirty;
  const activeDirty = dirty || operation.pending;
  const currentQuery = normalize(query.trim());
  const visible = data.bottles.filter((row) => row.bottle.status !== "closed"
    && normalize(`${row.identity.producerName} ${row.identity.wineName} ${row.identity.vintageYear ?? "NV"} ${row.locationLabel} ${row.bottle.bottleId}`).includes(currentQuery));
  const selection = { businessId: data.scope.tenantId, venueId: data.scope.venueId };
  const last = operation.journal?.status === "confirmed" && operation.journal.request.action === "service"
    ? operation.journal.request.command : null;
  const reversible = last && (last.kind === "pour" || last.kind === "waste") && last.bottleId === selectedId ? last : null;
  useEffect(() => {
    const guard = (event: Event) => { if (storageBlocked) { event.preventDefault(); setFormNotice({ message: "Restore recovery storage before changing workspace. Your form remains here.", tone: "risk" }); } };
    window.addEventListener("terroir:workspace-navigation", guard);
    return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [storageBlocked]);
  useEffect(() => {
    if (!activeDirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [activeDirty]);
  function choose(id: string) {
    if (!editor.current()) return;
    if (selectedId === id) return;
    if (operation.pending || operation.busy) { setFormNotice({ message: "Resolve the retained operation before choosing another bottle.", tone: "risk" }); return; }
    persist({ ...form, selectedId: id });
  }
  function persist(next: ServiceForm) {
    const result = editor.save(next);
    if (result === "blocked") return;
    setFormNotice({ message: result === "saved" ? "Bottle form retained on this browser. Stock has not changed." : "The bottle form could not be retained. No request can submit.", tone: result === "saved" ? "retained" : "risk" });
  }
  function update(patch: Partial<BottleForm>) {
    if (!editor.current() || !selected || locked) return;
    const current = draft ?? { bottle: selected.bottle, action: "", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" };
    persist({ ...form, forms: { ...form.forms, [selected.bottle.bottleId]: { ...current, ...patch } } });
  }
  function clearForm() { if (!editor.current() || !selectedId || operation.pending || operation.busy) return; const forms = { ...form.forms }; delete forms[selectedId]; persist({ ...form, forms }); }
  async function submitScoped(request: PhysicalRequest) {
    if (submittingRef.current || !editor.current()) return;
    submittingRef.current = true;
    const captured = editor.editor, token = captured.snapshot;
    try {
      if (!token) throw new Error("service_form_unavailable");
      const makeFrame = (outgoing: PhysicalRequest) => ({ workflow: "service" as const, actorUserId, scope: { actorId, tenantId, venueId },
        generation: captured.generation, editorRevision: captured.revision, request: outgoing,
        form: captured.form, failedSave: captured.status !== "ready", formsRaw: token.raw });
      const admission = captureWorkflowAdmission(operationStorage(), makeFrame(request));
      await verifyWorkflowAdmissionDigests(admission);
      if (!editor.current()) return;
      await operation.submit(request, undefined, (outgoing, pending) => {
        if (!editor.current() || pending.raw === null || canonicalPhysicalRequest(outgoing) !== canonicalPhysicalRequest(request)) return false;
        assertWorkflowAdmissionCurrent(admission, operationStorage(), makeFrame(outgoing), pending.raw);
        return true;
      });
    } catch { if (editor.current()) setFormNotice({ message: "Service or placement recovery changed. Keep both retained reviews; reload before sending.", tone: "risk" }); }
    finally { submittingRef.current = false; }
  }
  async function submit() {
    if (submittingRef.current || !editor.current() || !selected || !action || locked) return;
    try {
      const operationKey = crypto.randomUUID();
      let input: ServiceCommandInput;
      if (action === "open") input = { operationKey, kind: "open", preservationMethod: draft?.preservationMethod ?? "none" };
      else if (action === "close") input = { operationKey, kind: "close" };
      else if (action === "undo") {
        if (!reversible || !sameBottlePresent) throw new Error("Confirm the same physical bottle is present before undoing its last action.");
        input = { operationKey, kind: "undo", reversalOfOperationKey: reversible.operationKey,
          restoreMl: reversible.amountMl, confirmsSameBottlePresent: true };
      } else {
        if (!/^[0-9]{1,10}$/.test(amount)) throw new Error("Enter a whole amount above zero in ml.");
        input = action === "waste" ? { operationKey, kind: "waste", amountMl: Number(amount), reason }
          : { operationKey, kind: "pour", amountMl: Number(amount) };
      }
      const command = createServiceCommand(draft?.bottle ?? selected.bottle, data.scope, input);
      await submitScoped({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey, action: "service", command });
    } catch { if (!editor.current()) return; setFormNotice({ message: "Check this bottle's status, whole ml amount and waste reason. A close requires zero remaining volume.", tone: "risk" }); }
  }
  async function undoHistory(request: PhysicalRequest) {
    if (!editor.current() || !selected || locked || dirty || request.actorUserId !== actorUserId || !sameScope(request.scope, data.scope)
      || request.action !== "service" || request.command.kind !== "undo" || request.command.bottleId !== selected.bottle.bottleId) return;
    await submitScoped(request);
  }
  async function prepare(lotId: string) {
    if (!editor.current()) return;
    if (locked || dirty) { setFormNotice({ message: "Resolve the current bottle's attempt before preparing another lot.", tone: "risk" }); return; }
    await submitScoped({ version: 1, actorUserId: data.actorUserId, scope: data.scope,
      operationKey: crypto.randomUUID(), action: "materialize", command: { version: 1, lotId } });
  }
  return <div className="space-y-lg">
    <header><p className="text-control text-grey">{data.context.businessName}</p><h2 className="font-serif text-heading-sm">{data.context.venueName}</h2><nav aria-label="Venue tasks" className="mt-md flex flex-wrap gap-md">{([['Receive stock', '/pilot/receiving'], ['Stock count', '/pilot/count']] as const).map(([label, path]) => <Link key={path} className="inline-flex min-h-11 items-center text-control underline focus-ring" href={`${path}${scopeQuery(selection)}`} onClick={(event) => { if (!requestWorkspaceNavigation(`${path}${scopeQuery(selection)}`) || storageBlocked) { event.preventDefault(); setFormNotice({ message: "Resolve retained work before leaving service.", tone: "risk" }); } }}>{label}</Link>)}</nav></header>
    <AvailabilityPanel data={data} refresh={refresh} readState={readState} />
    <VenueWineView data={data} />
    <InventoryExportControl key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} actorUserId={actorUserId} scope={data.scope} venueName={data.context.venueName} />
    <HistoricalBottleBrowser key={`history:${actorUserId}:${actorId}:${tenantId}:${venueId}`} actorUserId={actorUserId} scope={data.scope} />
    <VenuePlacesPanel key={`places:${actorUserId}:${actorId}:${tenantId}:${venueId}`} actorUserId={actorUserId} scope={data.scope} selected={selected ?? null} getServiceWork={editor.getServiceWork} locked={baseLocked || anyServiceDraft} onCommitted={refresh} onDirty={setPlacementDirty} />
    <label className="block text-control font-medium">Search wines, locations or physical bottle IDs<input type="search" maxLength={200} className={`${INPUT} mt-xs`} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <OperationRecovery journal={operation.journal} busy={operation.busy} blocked={operation.blocked || placementDirty || storageBlocked} notice={placementDirty ? "Restore or resolve the retained place review before service actions." : operation.notice} retry={() => { if (editor.current() && !placementDirty && operation.journal) void submitScoped(operation.journal.request); }} abandon={() => { if (editor.current() && !placementDirty) operation.abandonRejected(); }} />
    <ul aria-label="Physical venue bottles" className="grid gap-sm sm:grid-cols-2">{(selected && !visible.some(row => row.bottle.bottleId === selected.bottle.bottleId) ? [...visible, selected] : visible).map((row) => <li key={row.bottle.bottleId} className={`${styles.card} ${selectedId === row.bottle.bottleId ? `${styles.selected} ${styles.selectedCard}` : ""}`}><p className={styles.location}>{row.locationLabel}</p><h3 className={`mt-sm ${styles.wineTitle}`}>{row.identity.wineName}</h3><p className="mt-xs text-control text-ink-soft">{row.identity.producerName}</p><p className="mt-xs text-control">{row.identity.vintageKind === "non_vintage" ? "NV" : row.identity.vintageYear ?? "Vintage unknown"} · {row.identity.volumeMl} ml</p><div className={styles.bottleRead}><BottleGauge remainingMl={row.bottle.remainingMl} capacityMl={row.bottle.capturedCapacityMl} /><div><p className={styles.remaining}>{row.bottle.remainingMl} <small>ml left</small></p><p className="mt-xs text-control text-ink-soft">{row.bottle.status} · {row.bottle.capturedCapacityMl} ml bottle</p></div></div><details className="mt-xs text-control text-grey"><summary>Physical ID: <span className={styles.mono}>…{row.bottle.bottleId.slice(-8)}</span></summary><p className={`${styles.mono} break-all`}>{row.bottle.bottleId}</p></details>{selectedId === row.bottle.bottleId ? <p className="mt-xs text-control font-medium">Selected bottle</p> : null}<PressButton className={`mt-md w-full ${selectedId === row.bottle.bottleId ? styles.selectedButton : ""}`} aria-pressed={selectedId === row.bottle.bottleId} disabled={storageBlocked || operation.pending || operation.busy} onClick={() => choose(row.bottle.bottleId)}>Physical bottle <span className={styles.mono}>{row.bottle.bottleId.slice(-6)}</span></PressButton>{selected && selected.bottle.bottleId === row.bottle.bottleId ? <div className="mt-md"><ActionIsland key={selectedId} label="Open bottle actions" title="Record a bottle action" dirty={activeDirty} blockedMessage="Resolve the form or check the retained receipt before closing. An uncertain attempt stays saved."><p className={styles.location}>{selected.locationLabel}</p><h3 className={`mt-sm ${styles.wineTitle}`}>{selected.identity.wineName}</h3><div className={styles.bottleRead}><BottleGauge remainingMl={selected.bottle.remainingMl} capacityMl={selected.bottle.capturedCapacityMl} /><p className={styles.remaining}>{selected.bottle.remainingMl} <small>ml left</small></p></div><details className="mt-sm text-control"><summary>Full bottle ID <span className={styles.mono}>…{selected.bottle.bottleId.slice(-8)}</span></summary><p className={`${styles.mono} break-all`}>{selected.bottle.bottleId}</p></details><p className="mt-xs text-control">Now: {selected.bottle.status} · {selected.bottle.remainingMl}/{selected.bottle.capturedCapacityMl} ml · version {selected.bottle.stateVersion}</p><p className="mt-xs text-control">Saved form: version {draft?.bottle.stateVersion ?? selected.bottle.stateVersion} · {draft?.bottle.remainingMl ?? selected.bottle.remainingMl} ml. If the bottle changed since this form was saved, recording is rejected.</p><form className="mt-md space-y-md" onSubmit={(event) => { event.preventDefault(); void submit(); }}><label className="block text-control">Action<select className={`${INPUT} mt-xs`} disabled={locked} value={action} onChange={(event) => update({ action: event.target.value as typeof action })}><option value="">Choose action</option><option value="open">Open</option><option value="pour">Pour</option><option value="waste">Waste</option><option value="close">Close empty bottle</option>{reversible ? <option value="undo">Undo last recorded pour/waste</option> : null}</select></label>{action === "open" ? <label className="block text-control">Preservation<select className={`${INPUT} mt-xs`} disabled={locked} value={draft?.preservationMethod ?? "none"} onChange={(event) => update({ preservationMethod: event.target.value as BottleForm["preservationMethod"] })}><option value="none">None</option><option value="coravin">Coravin</option><option value="argon">Argon</option><option value="vacuum">Vacuum</option></select></label> : null}{action === "pour" || action === "waste" ? <label className="block text-control">Amount in ml<input type="text" inputMode="numeric" maxLength={10} className={`${INPUT} mt-xs`} disabled={locked} value={amount} onChange={(event) => update({ amount: event.target.value })} /></label> : null}{action === "waste" ? <label className="block text-control">Waste reason<input className={`${INPUT} mt-xs`} maxLength={500} disabled={locked} value={reason} onChange={(event) => update({ reason: event.target.value })} /></label> : null}{action === "undo" ? <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" checked={sameBottlePresent} disabled={locked} onChange={(event) => update({ sameBottlePresent: event.target.checked })} />I confirm the same physical bottle is present</label> : null}<div className="flex flex-wrap gap-sm"><PressButton type="submit" tone="primary" busy={operation.busy} disabled={locked || !action}>Retain and record action</PressButton><PressButton disabled={storageBlocked || operation.pending || operation.busy} onClick={clearForm}>Clear unsubmitted form</PressButton></div></form></ActionIsland><div className="mt-sm"><ActionIsland label="Bottle history" title="Inspect this bottle’s history" dirty={operation.pending}><BottleHistory actorUserId={actorUserId} scope={data.scope} bottleId={selected.bottle.bottleId} stateVersion={selected.bottle.stateVersion} locked={locked || dirty} onUndo={undoHistory} /></ActionIsland></div></div> : null}</li>)}</ul>
    <p role="status" aria-label="Physical bottle search results" aria-atomic="true" className="text-control text-ink-soft">{selected && !visible.some(row => row.bottle.bottleId === selected.bottle.bottleId) ? selected.bottle.status === "closed" ? `${!visible.length ? currentQuery ? "No other physical bottles match this search. " : "No other open or sealed physical bottles. Received lots may need physical IDs prepared below. " : ""}This selected bottle is recorded as closed. It remains visible for review.${draft ? " Its current form remains in this tab." : ""}` : `${!visible.length ? "No physical bottles match this search. " : ""}The selected bottle remains visible${draft ? " with its current form" : ""}; it does not match this search.` : !visible.length ? "No physical bottles match. Received lots may need physical IDs prepared below." : ""}</p>

    <p role="status" className={`text-control ${formNotice.tone === "risk" ? "text-risk-ink" : "text-ink-soft"}`}>{editor.recoveryNotice || formNotice.message}</p>
    {storageBlocked && editor.editor.status === "unsaved" ? <div className="flex flex-wrap gap-sm"><PressButton onClick={() => {
      const result = editor.retry();
      if (result === "saved") setFormNotice({ message: "Bottle form retained on this browser. Stock has not changed.", tone: "retained" });
      else if (result === "unsaved") setFormNotice({ message: "The bottle form could not be retained. Storage is unavailable or changed in another tab.", tone: "risk" });
    }}>Retry retaining bottle form</PressButton><PressButton onClick={() => {
      const result = editor.reload();
      if (result === "ready") setFormNotice({ message: "Reloaded saved bottle forms from browser storage.", tone: "retained" });
    }}>Reload saved bottle forms</PressButton></div> : null}
    {storageBlocked && editor.editor.status === "unavailable" ? <div className="flex flex-wrap gap-sm"><PressButton onClick={() => {
      const result = editor.retry();
      if (result === "saved") setFormNotice({ message: "Bottle forms recovered from browser storage.", tone: "retained" });
    }}>Retry storage recovery</PressButton></div> : null}
    <section aria-label="Received lots awaiting physical IDs"><h3 className="font-serif text-subheading">Prepare received bottles</h3><p className="mt-xs text-control text-grey">Preparation assigns stable physical IDs to received stock. It does not add or deduct stock.</p><ul className="mt-md grid gap-sm">{data.lots.filter((lot) => lot.materializedCount === 0 && lot.packageCount > 0).map((lot) => <li key={`${lot.lotId}:${lot.custodyLocationId}`} className="rounded-card border border-edge p-md"><p className="text-control">{lot.locationLabel} · {lot.identity.producerName} {lot.identity.wineName} · {lot.packageCount} {lot.packageCount === 1 ? "package" : "packages"}</p><PressButton className="mt-sm" disabled={locked || dirty} onClick={() => void prepare(lot.lotId)}>Prepare physical bottle IDs</PressButton></li>)}</ul></section>
  </div>;
}
