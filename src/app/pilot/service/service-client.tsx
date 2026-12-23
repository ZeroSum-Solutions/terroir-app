"use client";

import { useEffect, useRef, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { sameScope } from "@/domains/custody/contract";
import { takeStockTurn } from "@/domains/custody/stock-turn";
import { captureWorkflowAdmission, assertWorkflowAdmissionCurrent, verifyWorkflowAdmissionDigests } from "@/domains/custody/workflow-admission";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { createServiceCommand, type ServiceCommandInput } from "@/domains/custody/physical-command";
import { changeBottleForm, serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { clearUnreadableSent, closeMark, dropRefusedSent, keepSent, markFrom, markRequest, mayMark, takeBackSent, type SentMark } from "@/domains/custody/service-sent";
import { createDisposalCommand } from "@/domains/custody/write-off";
import { usePublishAssistantEntity } from "@/lib/pilot/assistant-entity";
import { bottleToAskAbout } from "./ask-bottle";
import { AvailabilityPanel } from "./availability-panel";
import { BottleHistory } from "./bottle-history";
import { LossesPanel } from "./losses/losses-panel";
import { OperationRecovery } from "./operation-recovery";
import type { VenueSelection } from "./physical-client-api";
import { ServiceActionForm, ServiceBottleCard, entryOutdated, type ServiceAction } from "./service-bottle-card";
import { ServiceBottleList } from "./service-bottle-list";
import { ServiceKeptEntries, entryHasDetails, entryWords } from "./service-kept-entries";
import { BATCH_WAITING, TAB_BUSY, bottleHeld, bottleWaits, lotHeld, lotWaits } from "./batch-move/other-work";
import { NO_BATCH, ServiceMore, type BatchWork } from "./service-more-sections";
import { ServiceStorageControls, type ServiceNotice } from "./service-storage-controls";
import { serviceNamedBottles } from "./named-bottles";
import { StockWorkspaceLoader } from "./stock-workspace";
import { useServiceEditor } from "./use-service-editor";
import { operationStorage, usePhysicalOperation } from "./use-physical-operation";
import { entrySummary, refsFor } from "./service-words";
import { AccessNote, useVenueAbility } from "./venue-access";
import { useWorkspaceAccess, useWorkspaceHidden } from "./workspace-access";
import { bottleCommand, entryAwaiting, entryComplete, entryIsRecord, entryMarked, entryMatchesCommand, entryRecorded } from "./write-off/entry-state";
import { markBlocker } from "./write-off/mark-blocker";
import { MarkPanel } from "./write-off/mark-panel";
import { bottleNamer, requestWords } from "./write-off/request-words";
import { UnansweredEntries } from "./write-off/unanswered-entries";
import { sentStorage, useMarkAfterPour, useServiceSent } from "./write-off/use-service-sent";
import { COMP_FIRST, COMP_LEAVE_FAILED, COMP_LEAVE_LATE, COMP_LEFT, COMP_PRESS, COMP_UNSENT, COUNTED_SINCE, NOT_KEPT, OTHER_SENT, UNDO_REFUSED, UNREADABLE_SENT, markWords } from "./write-off/write-off-words";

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
  const [placementDirty, setPlacementDirty] = useState(true), [batchWork, setBatchWork] = useState<BatchWork>(NO_BATCH);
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
  // Held for the access it started under: once stock is read again, an answer still on its way no longer holds up a retry.
  const accessCurrent = useWorkspaceAccess(), submittingRef = useRef<(() => boolean) | null>(null);
  const submitting = () => submittingRef.current?.() === true;
  const statusRef = useRef<HTMLParagraphElement>(null);
  const [history, setHistory] = useState<{ id: string | null; turn: number }>({ id: null, turn: 0 }), historyFor = history.id;
  const openHistory = (id: string | null) => setHistory(({ turn }) => ({ id, turn: turn + 1 }));
  const focusEntry = useRef<string | null>(null), focusBottle = useRef<string | null>(null);
  // A confirmed request never replaces the aggregate forms record. Another
  // visible window may have added a different form while its ACK was pending.
  const operation = usePhysicalOperation(data, "service", () => refresh());
  const selected = data.bottles.find(({ bottle }) => bottle.bottleId === selectedId);
  const bottleRef = refsFor(data.bottles.map(row => row.bottle.bottleId));
  // Ask Terroir can be asked about the chosen bottle while it is on screen: on its card, or picked here to be moved by someone who can't pour.
  const askable = canAct || historyFor === selectedId && selected?.bottle.status === "sealed";
  const hidden = useWorkspaceHidden();
  usePublishAssistantEntity(selected && askable && !hidden ? bottleToAskAbout(data.scope, selected, data.bottles, bottleRef) : null);
  const anyServiceDraft = Object.values(form.forms).some(serviceFormMeaningful);
  /** Entries can't be saved, removed or sent while stock is refreshing or out of date, so no button offers it. */
  const readBehind = readState !== "current";
  const frozen = operation.pending || operation.busy || storageBlocked || readBehind;
  const baseLocked = frozen || operation.blocked;
  const selection = { businessId: data.scope.tenantId, venueId: data.scope.venueId };
  const sent = bottleCommand(operation.journal);
  const last = operation.journal?.status === "confirmed" ? sent : null;
  const lastRow = last ? data.bottles.find(({ bottle }) => bottle.bottleId === last.bottleId) : undefined;
  /** What this device sent, apart from any form. A pour given away is marked from here only. */
  const kept = useServiceSent(actorUserId, data.scope, operation.journal), proof = { journal: operation.journal, records: kept.records };
  const { open: mark, stage } = kept, markShown = mark && (stage === "unsent" || stage === "waiting" || stage === "refused") ? stage : null;
  const markBottle = mark?.request.action === "service" ? mark.request.command.bottleId : null;
  /** The entry left on the card says what the server just confirmed, whether or not stock has refreshed since. */
  const recorded = !!selected && !!draft && entryRecorded(draft, proof);
  /** The chosen bottle still shows its level from before the last confirmed entry, so nothing can be based on it yet. */
  const stockBehind = !!selected && (last?.bottleId === selectedId && selected.bottle.stateVersion <= last.expectedVersion || recorded && !!draft && selected.bottle.stateVersion <= draft.bottle.stateVersion
    || kept.records.some(({ request, receipt }) => receipt !== undefined && request.action === "service" && request.command.bottleId === selectedId && selected.bottle.stateVersion <= request.command.expectedVersion));
  const closed = baseLocked || placementDirty || batchWork.sending || !canAct || stockBehind || !!mark || !!kept.orphans.length || kept.unreadable;
  /** An unanswered move of several bottles holds only the sealed bottles it may have moved. */
  const held = !!selected && bottleHeld(batchWork.move, selected), locked = closed || held;
  /** Sent, but no answer came back: it may already be recorded, so nothing may call it unsent. */
  const awaiting = !!draft && entryAwaiting(draft, proof);
  /** A recorded entry is still on this device. Only the last request proves it was recorded, so nothing that
      would replace that request is offered until the entry is cleared with Done. */
  const finishedEntry = Object.values(form.forms).some(entry => entryRecorded(entry, proof));
  const dirty = draft ? serviceFormMeaningful(draft) && !recorded : false;
  const activeDirty = dirty || operation.pending || !!mark || !!kept.orphans.length;
  const blocker = markBlocker({ ability: ability.state, readState, editorConflict: !!editor.editor.conflict, storageBlocked, operationBlocked: operation.blocked, otherPending: operation.pending && operation.journal?.request.action !== "comp", placementOpen: placementDirty, batchSending: batchWork.sending });
  // A refresh that failed leaves the request it followed marked as busy, though nothing is being sent any more.
  const sending = operation.busy && readState !== "stale";
  const afterPour = useMarkAfterPour({ open: mark, stage, busy: sending, readState, blocker, send: markOnTheHouse });
  /** Changes with every confirmed entry, also one from another tab, so lists read before it can say they are behind. */
  const confirmedKey = operation.journal?.status === "confirmed" ? operation.journal.request.operationKey : null;
  const [revision, setRevision] = useState(confirmedKey);
  if (confirmedKey && confirmedKey !== revision) setRevision(confirmedKey);
  const canLeave = stage === "unsent" && !sending && readState !== "refreshing" && !afterPour.armed;
  /** Entries whose undo the server has refused while this page is open. */
  const [refusedUndos, setRefusedUndos] = useState<Record<string, string>>({});
  const refusedRequest = operation.refusal?.code === "PHYSICAL_REVERSAL_INVALID" && operation.refusal.operationKey === operation.journal?.request.operationKey ? sent : null;
  const undoRefusal = refusedRequest?.kind === "undo" ? { key: refusedRequest.reversalOfOperationKey, words: "restoreStatus" in refusedRequest && refusedRequest.restoreStatus === "sealed" ? COUNTED_SINCE : UNDO_REFUSED } : null;
  if (undoRefusal && refusedUndos[undoRefusal.key] !== undoRefusal.words) setRefusedUndos({ ...refusedUndos, [undoRefusal.key]: undoRefusal.words });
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
  // A finished bottle is chosen far below and shown up here once stock has loaded it by name.
  useEffect(() => {
    const card = focusBottle.current && focusBottle.current === selectedId && !readBehind ? document.getElementById(`bottle-card-${selectedId}`) : null;
    if (card) { focusBottle.current = null; card.focus(); }
  });
  async function markOnTheHouse() {
    const request = mark && stage === "unsent" && !blocker ? markRequest(mark) : null;
    if (request) await submitScoped(request);
  }
  /** A clear choice of its own. It ends the mark on this device; the pour stays recorded. */
  function leaveOrdinary() {
    if (!mark || !canLeave) return;
    const result = closeMark(sentStorage(), mark, "left"); kept.changed();
    if (result === "closed") { dropForm(entry => entryIsRecord(entry, mark)); setFormNotice({ message: COMP_LEFT, tone: "retained" }); }
    else setFormNotice({ message: result === "sent" ? COMP_LEAVE_LATE : COMP_LEAVE_FAILED, tone: "risk" });
    statusRef.current?.focus();
  }
  /** Entries still to be recorded: a finished one is dropped as soon as the next choice is made. */
  function openForms() {
    return Object.fromEntries(Object.entries(form.forms).filter(([, entry]) => !entryRecorded(entry, proof)));
  }
  /** One tap chooses the bottle and what happened to it. Without an action, or on a locked screen, it only moves the choice. */
  function pick(id: string, chosen?: Exclude<ServiceAction, "">) {
    if (!editor.current()) return;
    if (operation.pending || operation.busy) { setFormNotice({ message: "Finish or check the last entry before choosing another bottle.", tone: "risk" }); return; }
    const row = data.bottles.find(item => item.bottle.bottleId === id);
    if (!row) return;
    const forms = openForms(), existing = forms[id];
    focusEntry.current = chosen ? id : null;
    openHistory(chosen ? null : id);
    if (!chosen || closed || bottleHeld(batchWork.move, row) || existing?.action === chosen) {
      if (selectedId !== id) persist({ ...form, selectedId: id, forms }, true);
      if (chosen && mark) setFormNotice({ message: COMP_FIRST, tone: "risk" });
      return;
    }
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
    if (operation.pending || operation.busy) { setFormNotice({ message: "Finish or check the last entry before choosing another bottle.", tone: "risk" }); statusRef.current?.focus(); return; }
    openHistory(id); focusBottle.current = id;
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
  /** Removes only the entry that still says exactly what was sent. One changed since is somebody's newer entry and stays. */
  function dropForm(isIt: (entry: BottleForm) => boolean) {
    const id = Object.entries(form.forms).find(([, entry]) => isIt(entry))?.[0];
    return !id || !editor.current() || dropEntry(id);
  }
  function retry() {
    if (!canAct || !editor.current() || placementDirty || !operation.journal) return;
    void submitScoped(operation.journal.request);
  }
  function abandon() {
    const request = operation.journal?.request;
    if (!editor.current() || placementDirty || !request) return;
    const record = kept.records.find(item => item.request.operationKey === request.operationKey);
    if (request.action === "comp") {
      const refused = mark && stage === "refused" ? mark : null;
      if (refused && (!dropForm(entry => entryIsRecord(entry, refused)) || closeMark(sentStorage(), refused, "refused") !== "closed")) return;
    } else {
      if (!dropForm(entry => record ? entryIsRecord(entry, record) : !entry.comp && entryMatchesCommand(entry, sent))) return;
      dropRefusedSent(sentStorage(), request);
    }
    kept.changed(); operation.abandonRejected();
  }
  /** The person's confirmed choices are kept first; what is sent never comes from a form after that. */
  async function submitScoped(request: PhysicalRequest, confirmedMark?: SentMark): Promise<boolean | void> {
    if (submitting() || !editor.current()) return;
    const lock = accessCurrent, storage = sentStorage(), marks = request.action === "comp", again = operation.pending && canonicalPhysicalRequest(operation.journal!.request) === canonicalPhysicalRequest(request);
    submittingRef.current = lock;
    let mine = false;
    const captured = editor.editor, token = captured.snapshot;
    // One tab at a time looks at what this device keeps, saves its entry and starts sending it.
    const turn = await takeStockTurn(actorUserId, data.scope);
    try {
      if (!editor.current()) return;
      if (turn.state === "busy") { setFormNotice({ message: TAB_BUSY, tone: "risk" }); return; }
      // Another tab may have left a batch without an answer. Checking an entry that was already sent never waits for it.
      const command = request.action === "service" || request.action === "write_off" || request.action === "materialize" ? request.command : null;
      const waits = command && ("bottleId" in command ? bottleWaits(actorUserId, data.scope, data.bottles.find(({ bottle }) => bottle.bottleId === command.bottleId))
        : lotWaits(actorUserId, data.scope, data.lots.find(lot => lot.lotId === command.lotId)));
      if (!operation.pending && waits) { setFormNotice({ message: BATCH_WAITING, tone: "risk" }); return; }
      if (!token) throw new Error("service_form_unavailable");
      const makeFrame = (outgoing: PhysicalRequest) => ({ workflow: "service" as const, actorUserId, scope: { actorId, tenantId, venueId },
        generation: captured.generation, editorRevision: captured.revision, request: outgoing,
        form: captured.form, failedSave: captured.status !== "ready", formsRaw: token.raw });
      const admission = captureWorkflowAdmission(operationStorage(), makeFrame(request));
      await verifyWorkflowAdmissionDigests(admission);
      if (!editor.current()) return;
      let before = false;
      if (!marks && !again) {
        const result = keepSent(storage, request, confirmedMark);
        mine = result === "kept"; before = result === "again";
        if (!mine && !before) { setFormNotice({ message: result === "other" ? OTHER_SENT : result === "unreadable" ? UNREADABLE_SENT : NOT_KEPT, tone: "risk" }); statusRef.current?.focus(); return; }
      }
      // One the journal holds may already have reached the server, so checking it is always allowed.
      const markable = () => !marks || again || mayMark(storage, request);
      if (!markable()) { setFormNotice({ message: COMP_LEAVE_LATE, tone: "risk" }); return; }
      return await operation.submit(request, undefined, (outgoing, pending) => {
        if (!editor.current() || !markable() || pending.raw === null || canonicalPhysicalRequest(outgoing) !== canonicalPhysicalRequest(request)) return false;
        assertWorkflowAdmissionCurrent(admission, operationStorage(), makeFrame(outgoing), pending.raw);
        turn.release();
        return true;
      }, before);
    } catch { if (editor.current()) setFormNotice({ message: "Something changed in another tab. Reload the page before sending; your entries are kept.", tone: "risk" }); }
    finally { if (mine) takeBackSent(storage, request); turn.release(); if (submittingRef.current === lock) submittingRef.current = null; kept.changed(); }
  }
  async function submit() {
    if (submitting() || !editor.current() || !selected || !action || locked || recorded || entryOutdated(selected, draft) || !entryComplete(draft)) return;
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
      const command = createServiceCommand(draft?.bottle ?? selected.bottle, data.scope, input), comp = action === "pour" ? draft?.comp : undefined;
      const confirmedMark = comp ? markFrom(crypto.randomUUID(), comp.reason, comp.note) : undefined;
      const recordedNow = await submitScoped({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey, action: "service", command }, confirmedMark);
      // Only a pour this press recorded is marked without another one. After a retry or an access check, a person decides.
      if (confirmedMark && recordedNow) afterPour.arm(confirmedMark.operationKey);
    } catch { if (!editor.current()) return; setFormNotice({ message: "Check the entry: amounts are whole ml above zero and no more than what’s left, waste needs a reason, and only an empty bottle can be closed.", tone: "risk" }); }
  }
  async function undoHistory(request: PhysicalRequest) {
    if (!editor.current() || !selected || locked || dirty || finishedEntry || request.actorUserId !== actorUserId || !sameScope(request.scope, data.scope)
      || request.action !== "service" && request.action !== "write_off" || request.command.kind !== "undo" || request.command.bottleId !== selected.bottle.bottleId) return;
    await submitScoped(request);
  }
  async function prepare(lotId: string) {
    if (!editor.current() || !canAct) return;
    const lot = data.lots.find(item => item.lotId === lotId);
    if (lot && lotHeld(batchWork.move, batchWork.setup, lot)) { setFormNotice({ message: BATCH_WAITING, tone: "risk" }); return; }
    if (closed || dirty || finishedEntry) { setFormNotice({ message: "Finish the current bottle entry before setting up more bottles.", tone: "risk" }); return; }
    await submitScoped({ version: 1, actorUserId: data.actorUserId, scope: data.scope,
      operationKey: crypto.randomUUID(), action: "materialize", command: { version: 1, lotId } });
  }
  const bottleName = bottleNamer(data.bottles, bottleRef), markOnCard = canAct && !!selected && !!markShown && markBottle === selectedId;
  const sentMark = kept.records.find(({ request }) => request.operationKey === operation.journal?.request.operationKey)?.mark;
  const markPanel = (name?: string) => mark && markShown ? <MarkPanel record={mark} stage={markShown} bottleName={name} sending={operation.busy && operation.journal?.request.action === "comp"} next={afterPour.armed && readState === "refreshing"} blocker={blocker} canLeave={canLeave} onMark={() => void markOnTheHouse()} onLeave={leaveOrdinary} /> : null;
  /** One place says it, and says it aloud: how the last entry went, and for a pour given away how its mark is going. */
  function recoveryNotice() {
    const { journal, notice } = operation, waiting = journal?.status === "prepared" || journal?.status === "uncertain";
    if (ability.state === "denied" && waiting) return journal.request.action === "comp" ? "The pour is recorded. Marking it as on the house needs Service access." : "We couldn’t confirm this entry was recorded, and sending it again needs Service access. It is kept on this device.";
    if (undoRefusal) return `Not undone. ${undoRefusal.words}`;
    if (stage === "unsent" && !sending) return `${COMP_UNSENT} ${afterPour.armed && readState === "refreshing" ? "Stock is reloading, then it’s marked." : blocker ?? COMP_PRESS}`;
    if (placementDirty) return "A place change is still open under “Places and moving bottles”. Finish or clear it before recording pours.";
    return held && !operation.pending ? BATCH_WAITING : notice;
  }
  const undoLocked = readBehind ? "Refresh stock above before undoing an entry." : placementDirty ? "Finish or clear the open place change before undoing an entry." : batchWork.sending ? "Several bottles are being moved or set up. You can undo an entry once that’s done." : held ? BATCH_WAITING
    : mark ? COMP_FIRST : operation.busy ? "An entry is being sent." : operation.pending || kept.orphans.length ? "Settle the last entry above before undoing an earlier one." : "Finish or clear the entry above before undoing an earlier one.";
  const lastRequest = operation.journal?.request;
  const confirmedMarkWords = operation.journal?.status === "confirmed" && lastRequest?.action === "comp" ? `${lastRequest.command.amountMl} ml pour from ${bottleName(lastRequest.command.bottleId)}, on the house (${markWords(lastRequest.command)})` : "";
  const setupLots = data.lots.filter((lot) => lot.materializedCount === 0 && lot.packageCount > 0);
  return <div className="space-y-lg">
    <header><AvailabilityPanel data={data} refresh={refresh} readState={readState}><h2 className="break-words text-control text-grey">At <span className="font-medium text-ink">{data.context.venueName}</span> · {data.context.businessName}</h2></AvailabilityPanel></header>
    <AccessNote ability={ability} task="service" viewOnly selection={selection} />
    {canAct || ability.state === "denied" ? <ServiceKeptEntries forms={form.forms} selectedId={selectedId} denied={!canAct} sent={proof} bottles={data.bottles} refText={bottleRef} disabled={frozen}
      onRemove={id => { removeEntry(id); statusRef.current?.focus(); }} /> : null}
    <OperationRecovery journal={operation.journal} summary={last && lastRow ? entrySummary(last, lastRow.identity.wineName) : confirmedMarkWords} asked={operation.journal ? requestWords(operation.journal.request, data, bottleRef, sentMark) : ""} busy={operation.busy} blocked={operation.blocked || placementDirty || storageBlocked || readBehind} retryBlocked={!canAct}
      focusAfter={selectedId ? [`bottle-result-${selectedId}`, `bottle-form-${selectedId}`] : undefined}
      notice={recoveryNotice()} retry={retry} abandon={abandon} />
    {mark && markShown && !markOnCard ? markPanel(bottleName(markBottle!)) : null}
    <UnansweredEntries orphans={kept.orphans} words={({ request, mark: own }) => requestWords(request, data, bottleRef, own)} unreadable={kept.unreadable} disabled={operation.busy} checkDisabled={frozen || operation.blocked || !canAct || placementDirty}
      onCheck={request => void submitScoped(request)} onClear={() => { const cleared = clearUnreadableSent(sentStorage(), actorUserId, data.scope); kept.changed(); setFormNotice(cleared ? { message: "Cleared. Check the bottle’s history before entering it again.", tone: "retained" } : { message: "This device couldn’t clear it. Try again, or reload the page.", tone: "risk" }); statusRef.current?.focus(); }} />
    {canAct ? <ServiceBottleList bottles={data.bottles} selected={selected ?? null} hasDraft={dirty && !awaiting} query={query} onQuery={setQuery} setupWaiting={setupLots.length > 0} renderCard={(row) => <ServiceBottleCard key={row.bottle.bottleId} row={row} refText={bottleRef(row.bottle.bottleId)} selected={selectedId === row.bottle.bottleId} canAct={canAct}
      quickDisabled={frozen} undoable={!!reversible && selectedId === row.bottle.bottleId} onPick={chosen => pick(row.bottle.bottleId, chosen)}>
      {selected && selected.bottle.bottleId === row.bottle.bottleId ? <>
        {markOnCard ? markPanel()
        : <ServiceActionForm key={selectedId} row={selected} draft={draft} recorded={recorded} marked={!!draft && entryMarked(draft, proof)} awaiting={awaiting} stockBehind={stockBehind} locked={locked} busy={operation.busy && !readBehind} undoTarget={reversible} clearDisabled={frozen} onChange={update} onSubmit={() => void submit()} onClear={() => { removeEntry(selected.bottle.bottleId); document.getElementById(`bottle-card-${selectedId}`)?.focus(); }} />}
        <div className="mt-sm"><ActionIsland key={`${selectedId}:${historyFor === selectedId ? history.turn : 0}`} defaultOpen={historyFor === selectedId} label="Bottle history" title="This bottle’s history" dirty={operation.pending}><BottleHistory actorUserId={actorUserId} scope={data.scope} bottleId={selected.bottle.bottleId} shown={selected} revision={revision} refusedUndos={refusedUndos} locked={locked || dirty || finishedEntry} lockedReason={undoLocked} onUndo={undoHistory} /></ActionIsland></div>
      </> : null}</ServiceBottleCard>} /> : null}
    <p ref={statusRef} tabIndex={-1} role="status" className={`text-control ${formNotice.tone === "risk" ? "text-risk-ink" : "text-ink-soft"}`}>{(!formNotice.urgent && editor.recoveryNotice) || ((recorded || awaiting) && formNotice.message === SAVED ? "" : formNotice.message)}</p>
    <ServiceStorageControls editor={editor} storageBlocked={storageBlocked} disabled={readBehind} onNotice={setFormNotice} />
    <ServiceMore data={data} canAct={canAct} viewOnly={ability.state === "denied"} setupLots={setupLots} setupDisabled={closed || dirty || finishedEntry} setupHint={dirty || finishedEntry ? "Finish or clear the bottle entry above first." : ""} onPrepare={lotId => void prepare(lotId)} onBatchWork={setBatchWork} onChooseFinished={canAct ? pickFinished : undefined} revision={revision}
      places={{ selected: selected ?? null, choices: canAct ? null : data.bottles.filter(row => row.bottle.status === "sealed"), onChoose: id => pick(id), refText: bottleRef, getServiceWork: editor.getServiceWork, locked: baseLocked || anyServiceDraft, lockedHint: anyServiceDraft ? "A bottle entry is still open above. Finish or clear it, or press Done if it’s saved, and then you can change places." : "", onCommitted: refresh, onDirty: setPlacementDirty, placementOpen: placementDirty, needsAttention: placementDirty && (operation.pending || anyServiceDraft) }} />
    <LossesPanel revision={revision} key={`losses:${actorUserId}:${actorId}:${tenantId}:${venueId}`} actorUserId={actorUserId} scope={data.scope} />
  </div>;
}
