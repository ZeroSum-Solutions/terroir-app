"use client";

import { useEffect, useRef, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { sameScope } from "@/domains/custody/contract";
import { captureWorkflowAdmission, assertWorkflowAdmissionCurrent, verifyWorkflowAdmissionDigests } from "@/domains/custody/workflow-admission";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { createServiceCommand, type ServiceCommandInput } from "@/domains/custody/physical-command";
import { changeBottleForm, serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { createDisposalCommand } from "@/domains/custody/write-off";
import { AvailabilityPanel } from "./availability-panel";
import { BottleHistory } from "./bottle-history";
import { LossesPanel } from "./losses/losses-panel";
import { OperationRecovery } from "./operation-recovery";
import type { VenueSelection } from "./physical-client-api";
import { ServiceActionForm, ServiceBottleCard, entryOutdated, type ServiceAction } from "./service-bottle-card";
import { ServiceBottleList } from "./service-bottle-list";
import { ServiceKeptEntries, entryHasDetails, entryWords } from "./service-kept-entries";
import { batchWaiting } from "./batch-move/other-work";
import { BATCH_WAITING, ServiceMore, type BatchWork } from "./service-more-sections";
import { ServiceStorageControls, type ServiceNotice } from "./service-storage-controls";
import { serviceNamedBottles } from "./named-bottles";
import { StockWorkspaceLoader } from "./stock-workspace";
import { useServiceEditor } from "./use-service-editor";
import { operationStorage, usePhysicalOperation } from "./use-physical-operation";
import { entrySummary, refsFor } from "./service-words";
import { AccessNote, useVenueAbility } from "./venue-access";
import { CompStatus } from "./write-off/comp-status";
import { bottleCommand, compRequest, compStage, compUnsettled, entryComplete, entryMatchesCommand, entryRecorded } from "./write-off/entry-state";
import { COMP_FIRST } from "./write-off/write-off-words";

export const SAVED = "Saved on this device. Not recorded yet.";
export const NOT_SAVED = "This device couldn’t save the entry, so it can’t be sent yet. Try saving again.";

export function ServiceClient({ initialScope }: { initialScope?: VenueSelection }) {
  return <StockWorkspaceLoader initialScope={initialScope} preserveOnRefresh namedBottles={serviceNamedBottles}>{(data, refresh, readState) => <ServiceWorkspace data={data} refresh={refresh} readState={readState} />}</StockWorkspaceLoader>;
}
function ServiceWorkspace({ data, refresh, readState }: { data: StockWorkspace; refresh: () => void; readState: AvailabilityReadState }) {
  const { actorUserId, scope: { actorId, tenantId, venueId } } = data;
  const ability = useVenueAbility(tenantId, venueId, "service");
  const canAct = ability.state === "allowed";
  const [query, setQuery] = useState("");
  const [placementDirty, setPlacementDirty] = useState(true), [batchWork, setBatchWork] = useState<BatchWork>("clear");
  const editor = useServiceEditor(actorUserId, data.scope);
  const form = editor.form, storageBlocked = !editor.ready;
  const selectedId = form.selectedId;
  const draft = selectedId ? form.forms[selectedId] : undefined;
  const action = draft?.action ?? "";
  const amount = draft?.amount ?? "";
  const reason = draft?.reason ?? "";
  const sameBottlePresent = draft?.sameBottlePresent ?? false;
  const [formNotice, setFormNotice] = useState<ServiceNotice>({ message: "", tone: "retained" });
  // A note about this window's own entry no longer applies once another window's entries replace it.
  const [adoptions, setAdoptions] = useState(editor.adoptions);
  if (adoptions !== editor.adoptions) { setAdoptions(editor.adoptions); setFormNotice({ message: "", tone: "retained" }); }
  const submittingRef = useRef(false);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const focusEntry = useRef<string | null>(null);
  // A confirmed request never replaces the aggregate forms record. Another
  // visible window may have added a different form while its ACK was pending.
  const operation = usePhysicalOperation(data, "service", () => refresh());
  const selected = data.bottles.find(({ bottle }) => bottle.bottleId === selectedId);
  const anyServiceDraft = Object.values(form.forms).some(serviceFormMeaningful);
  /** Entries can't be saved, removed or sent while stock is refreshing or out of date, so no button offers it. */
  const readBehind = readState !== "current";
  const frozen = operation.pending || operation.busy || storageBlocked || readBehind;
  const baseLocked = frozen || operation.blocked;
  const selection = { businessId: data.scope.tenantId, venueId: data.scope.venueId };
  const sent = bottleCommand(operation.journal);
  const last = operation.journal?.status === "confirmed" ? sent : null;
  const lastRow = last ? data.bottles.find(({ bottle }) => bottle.bottleId === last.bottleId) : undefined;
  const unanswered = operation.journal?.status === "prepared" || operation.journal?.status === "uncertain" ? sent : null;
  /** The entry left on the card says what the server just confirmed, whether or not stock has refreshed since. */
  const recorded = !!selected && !!draft && entryRecorded(draft, operation.journal);
  /** A recorded pour whose place on the house isn't settled. Nothing else is entered until it is, so it can't be lost. */
  const stage = compStage(draft, operation.journal);
  const unsettled = Object.entries(form.forms).find(([, entry]) => compUnsettled(entry, operation.journal))?.[0] ?? null;
  /** The chosen bottle still shows its level from before the last confirmed entry, so nothing can be based on it yet. */
  const stockBehind = !!selected && last?.bottleId === selectedId && selected.bottle.stateVersion <= last.expectedVersion
    || !!selected && recorded && !!draft && selected.bottle.stateVersion <= draft.bottle.stateVersion;
  const locked = baseLocked || placementDirty || batchWork !== "clear" || !canAct || stockBehind || !!unsettled;
  /** Sent, but no answer came back: it may already be recorded, so nothing may call it unsent. */
  const awaiting = !!draft && entryMatchesCommand(draft, unanswered);
  /** A recorded entry is still on this device. Only the last request proves it was recorded, so nothing that
      would replace that request is offered until the entry is cleared with Done. */
  const finishedEntry = Object.values(form.forms).some(entry => entryRecorded(entry, operation.journal));
  const dirty = draft ? serviceFormMeaningful(draft) && !recorded : false;
  const activeDirty = dirty || operation.pending || !!unsettled;
  const bottleRef = refsFor(data.bottles.map(row => row.bottle.bottleId));
  /** Undo last only works while that entry is the bottle's latest change; anything older is undone from its history. */
  const reversible = last && (last.kind === "pour" || last.kind === "waste") && last.bottleId === selectedId
    && selected?.bottle.stateVersion === last.expectedVersion + 1 ? last : null;
  useEffect(() => {
    const guard = (event: Event) => { if (storageBlocked) { event.preventDefault(); setFormNotice({ message: "This device can’t save entries right now. Stay on this page; your entry is still here.", tone: "risk" }); } };
    window.addEventListener("terroir:workspace-navigation", guard);
    return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [storageBlocked]);
  useEffect(() => {
    if (!activeDirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [activeDirty]);
  // The tapped quick action leaves the page when its card opens, so focus moves to the entry it started.
  useEffect(() => {
    if (!focusEntry.current || focusEntry.current !== selectedId) return;
    const panel = document.querySelector(`[data-bottle-form="${selectedId}"]`);
    const target = panel?.querySelector<HTMLElement>('input[inputmode="numeric"]:not([disabled])') ?? panel?.querySelector<HTMLElement>('[aria-pressed="true"]:not([disabled])');
    if (target) { focusEntry.current = null; target.focus(); }
  });
  // “Record pour on the house” is one confirmed choice with two requests: marking names the recorded pour, so it can only
  // follow once stock is current again. A page opened later never sends it by itself; its card asks.
  const [marking, setMarking] = useState<string | null>(null);
  const markSent = useRef<string | null>(null);
  const markReady = stage === "unsent" && canAct && !baseLocked && !placementDirty && !stockBehind;
  useEffect(() => {
    if (!markReady || !marking || marking !== draft?.comp?.operationKey || markSent.current === marking) return;
    markSent.current = marking;
    void markOnTheHouse();
  });
  async function markOnTheHouse() {
    try {
      const request = draft && compRequest(draft, operation.journal, actorUserId, data.scope);
      if (request && markReady) await submitScoped(request);
    } finally { setMarking(null); }
  }
  /** Entries still to be recorded or marked: a finished one is dropped as soon as the next choice is made. */
  function openForms() {
    return Object.fromEntries(Object.entries(form.forms).filter(([, entry]) => !entryRecorded(entry, operation.journal) || compUnsettled(entry, operation.journal)));
  }
  /** One tap chooses the bottle and what happened to it. Without an action, or on a locked screen, it only moves the choice. */
  function pick(id: string, chosen?: Exclude<ServiceAction, "">) {
    if (!editor.current()) return;
    if (operation.pending || operation.busy) { setFormNotice({ message: "Finish or check the last entry before choosing another bottle.", tone: "risk" }); return; }
    if (unsettled && unsettled !== id) { setFormNotice({ message: COMP_FIRST, tone: "risk" }); return; }
    const row = data.bottles.find(item => item.bottle.bottleId === id);
    if (!row) return;
    const forms = openForms(), existing = forms[id];
    focusEntry.current = chosen ? id : null;
    setHistoryFor(chosen ? null : id);
    if (!chosen || locked || existing?.action === chosen) { if (selectedId !== id) persist({ ...form, selectedId: id, forms }, true); return; }
    // An entry with something filled in is opened as it was left; only a choice inside its card changes it.
    if (existing && entryHasDetails(existing)) {
      if (persist({ ...form, selectedId: id, forms }, true)) setFormNotice({ message: `This bottle already had an entry you hadn’t finished: ${entryWords(existing)}. Finish it, change it or cancel it here.`, tone: "retained" });
      return;
    }
    const current = existing ?? { bottle: row.bottle, action: "" as const, amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" as const };
    persist({ ...form, selectedId: id, forms: { ...forms, [id]: changeBottleForm(current, { action: chosen }) } });
  }
  /** Stock lists live bottles only, so a finished one is chosen first and then loaded by name. */
  function pickFinished(id: string) {
    if (!editor.current()) return;
    if (operation.pending || operation.busy || unsettled) { setFormNotice({ message: unsettled ? COMP_FIRST : "Finish or check the last entry before choosing another bottle.", tone: "risk" }); return; }
    setHistoryFor(id);
    if (persist({ ...form, selectedId: id, forms: openForms() }, true)) refresh();
  }
  function persist(next: ServiceForm, choiceOnly = false) {
    const result = editor.save(next);
    if (result === "blocked") return false;
    setFormNotice({ message: result !== "saved" ? NOT_SAVED : choiceOnly ? "" : SAVED, tone: result === "saved" ? "retained" : "risk" });
    return result === "saved";
  }
  function update(patch: Partial<BottleForm>) {
    if (!editor.current() || !selected || locked) return;
    const forms = openForms(), current = forms[selected.bottle.bottleId] ?? { bottle: selected.bottle, action: "", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" };
    persist({ ...form, forms: { ...forms, [selected.bottle.bottleId]: changeBottleForm(current, patch) } });
  }
  function removeEntry(id: string) {
    if (!editor.current() || operation.pending || operation.busy) return;
    dropEntry(id);
  }
  function dropEntry(id: string) { const forms = { ...form.forms }; delete forms[id]; return persist({ ...form, forms }, true); }
  function retry() {
    if (!canAct || !editor.current() || placementDirty || !operation.journal) return;
    // The pour being checked was confirmed together with marking it, so its answer carries on to that.
    if (stage === "with-pour" && awaiting) setMarking(draft?.comp?.operationKey ?? null);
    void submitScoped(operation.journal.request);
  }
  function abandon() {
    if (!editor.current() || placementDirty) return;
    // Without the refused request nothing would show that this pour is recorded, so its entry goes first.
    if (operation.journal?.request.action === "comp" && unsettled && !dropEntry(unsettled)) return;
    operation.abandonRejected();
  }
  async function submitScoped(request: PhysicalRequest) {
    if (submittingRef.current || !editor.current()) return;
    // Another tab may have left a batch without an answer. Checking an entry that was already sent never waits for it.
    if (!operation.pending && batchWaiting(actorUserId, data.scope)) { setFormNotice({ message: BATCH_WAITING, tone: "risk" }); return; }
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
    } catch { if (editor.current()) setFormNotice({ message: "Something changed in another tab. Reload the page before sending; your entries are kept.", tone: "risk" }); }
    finally { submittingRef.current = false; }
  }
  async function submit() {
    if (submittingRef.current || !editor.current() || !selected || !action || locked || recorded || entryOutdated(selected, draft) || !entryComplete(draft)) return;
    try {
      const operationKey = crypto.randomUUID();
      if (action === "write_off" || action === "sell_bottle") {
        const command = createDisposalCommand(draft?.bottle ?? selected.bottle, data.scope, action === "sell_bottle" ? { operationKey, kind: "sell_bottle" }
          : { operationKey, kind: "write_off", reason: draft?.writeOffReason, note: reason.trim() || null });
        await submitScoped({ version: 1, actorUserId, scope: data.scope, operationKey, action: "write_off", command });
        return;
      }
      let input: ServiceCommandInput;
      if (action === "open") input = { operationKey, kind: "open", preservationMethod: draft?.preservationMethod ?? "none" };
      else if (action === "close") input = { operationKey, kind: "close" };
      else if (action === "undo") {
        if (!reversible || !sameBottlePresent) throw new Error("same_bottle_unconfirmed");
        input = { operationKey, kind: "undo", reversalOfOperationKey: reversible.operationKey,
          restoreMl: reversible.amountMl, confirmsSameBottlePresent: true };
      } else {
        if (!/^[0-9]{1,10}$/.test(amount)) throw new Error("whole_ml_required");
        input = action === "waste" ? { operationKey, kind: "waste", amountMl: Number(amount), reason }
          : { operationKey, kind: "pour", amountMl: Number(amount) };
      }
      setMarking(draft?.comp?.operationKey ?? null);
      const command = createServiceCommand(draft?.bottle ?? selected.bottle, data.scope, input);
      await submitScoped({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey, action: "service", command });
    } catch { if (!editor.current()) return; setFormNotice({ message: "Check the entry: amounts are whole ml above zero and no more than what’s left, waste needs a reason, and only an empty bottle can be closed.", tone: "risk" }); }
  }
  async function undoHistory(request: PhysicalRequest) {
    if (!editor.current() || !selected || locked || dirty || finishedEntry || request.actorUserId !== actorUserId || !sameScope(request.scope, data.scope)
      || request.action !== "service" && request.action !== "write_off" || request.command.kind !== "undo" || request.command.bottleId !== selected.bottle.bottleId) return;
    await submitScoped(request);
  }
  async function prepare(lotId: string) {
    if (!editor.current() || !canAct) return;
    if (locked || dirty || finishedEntry) { setFormNotice({ message: "Finish the current bottle entry before setting up more bottles.", tone: "risk" }); return; }
    await submitScoped({ version: 1, actorUserId: data.actorUserId, scope: data.scope,
      operationKey: crypto.randomUUID(), action: "materialize", command: { version: 1, lotId } });
  }
  const setupLots = data.lots.filter((lot) => lot.materializedCount === 0 && lot.packageCount > 0);
  return <div className="space-y-lg">
    <header><AvailabilityPanel data={data} refresh={refresh} readState={readState}><h2 className="break-words text-control text-grey">At <span className="font-medium text-ink">{data.context.venueName}</span> · {data.context.businessName}</h2></AvailabilityPanel></header>
    <AccessNote ability={ability} task="service" viewOnly selection={selection} />
    {canAct || ability.state === "denied" ? <ServiceKeptEntries forms={form.forms} selectedId={selectedId} denied={!canAct} journal={operation.journal} bottles={data.bottles} refText={bottleRef} disabled={frozen}
      onRemove={id => { removeEntry(id); statusRef.current?.focus(); }} /> : null}
    <OperationRecovery journal={operation.journal} summary={last && lastRow ? entrySummary(last, lastRow.identity.wineName) : ""} busy={operation.busy} blocked={operation.blocked || placementDirty || storageBlocked || readBehind} retryBlocked={!canAct}
      notice={ability.state === "denied" && operation.pending ? operation.journal?.request.action === "comp" ? "The pour is recorded. Marking it as on the house needs Service access." : "We couldn’t confirm this entry was recorded, and sending it again needs Service access. It is kept on this device." : placementDirty ? "A place change is still open under “Places and moving bottles”. Finish or clear it before recording pours." : batchWork === "waiting" && !operation.pending ? BATCH_WAITING : operation.notice} retry={retry} abandon={abandon} />
    {canAct ? <ServiceBottleList bottles={data.bottles} selected={selected ?? null} hasDraft={dirty && !awaiting} query={query} onQuery={setQuery} setupWaiting={setupLots.length > 0} renderCard={(row) => <ServiceBottleCard key={row.bottle.bottleId} row={row} refText={bottleRef(row.bottle.bottleId)} selected={selectedId === row.bottle.bottleId} canAct={canAct}
      quickDisabled={frozen} undoable={!!reversible && selectedId === row.bottle.bottleId} onPick={chosen => pick(row.bottle.bottleId, chosen)}>
      {selected && selected.bottle.bottleId === row.bottle.bottleId ? <>
        {draft && (stage === "unsent" || stage === "waiting" || stage === "refused") ? <CompStatus entry={draft} stage={stage} sending={readState !== "stale" && (operation.busy || stage === "unsent" && marking === draft.comp?.operationKey)} stale={readState === "stale"} disabled={frozen || !markReady} onMark={() => void markOnTheHouse()} onLeave={() => removeEntry(selected.bottle.bottleId)} />
        : <ServiceActionForm key={selectedId} row={selected} draft={draft} recorded={recorded} awaiting={awaiting} stockBehind={stockBehind} locked={locked} busy={operation.busy && !readBehind} undoable={!!reversible} clearDisabled={frozen} onChange={update} onSubmit={() => void submit()} onClear={() => removeEntry(selected.bottle.bottleId)} />}
        <div className="mt-sm"><ActionIsland key={`${selectedId}:${historyFor === selectedId}`} defaultOpen={historyFor === selectedId} label="Bottle history" title="This bottle’s history" dirty={operation.pending}><BottleHistory actorUserId={actorUserId} scope={data.scope} bottleId={selected.bottle.bottleId} stateVersion={selected.bottle.stateVersion} locked={locked || dirty || finishedEntry} onUndo={undoHistory} /></ActionIsland></div>
      </> : null}</ServiceBottleCard>} /> : null}
    <p ref={statusRef} tabIndex={-1} role="status" className={`text-control ${formNotice.tone === "risk" ? "text-risk-ink" : "text-ink-soft"}`}>{(!formNotice.urgent && editor.recoveryNotice) || ((recorded || awaiting) && formNotice.message === SAVED ? "" : formNotice.message)}</p>
    <ServiceStorageControls editor={editor} storageBlocked={storageBlocked} disabled={readBehind} onNotice={setFormNotice} />
    <ServiceMore data={data} canAct={canAct} viewOnly={ability.state === "denied"} setupLots={setupLots} setupDisabled={locked || dirty || finishedEntry} setupHint={dirty || finishedEntry ? "Finish or clear the bottle entry above first." : ""} onPrepare={lotId => void prepare(lotId)} onBatchWork={setBatchWork} onChooseFinished={canAct ? pickFinished : undefined}
      places={{ selected: selected ?? null, choices: canAct ? null : data.bottles.filter(row => row.bottle.status === "sealed"), onChoose: id => pick(id), refText: bottleRef, getServiceWork: editor.getServiceWork, locked: baseLocked || anyServiceDraft, lockedHint: anyServiceDraft ? "A bottle entry is still open above. Finish or clear it, or press Done if it’s saved, and then you can change places." : "", onCommitted: refresh, onDirty: setPlacementDirty, placementOpen: placementDirty, needsAttention: placementDirty && (operation.pending || anyServiceDraft) }} />
    <LossesPanel key={`losses:${actorUserId}:${actorId}:${tenantId}:${venueId}`} actorUserId={actorUserId} scope={data.scope} />
  </div>;
}
