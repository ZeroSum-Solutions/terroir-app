"use client";

import { useEffect, useRef, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { sameScope } from "@/domains/custody/contract";
import { SETUP_MAX_BOTTLES, type PhysicalRequest } from "@/domains/custody/physical-request";
import { createServiceCommand, type ServiceCommandInput } from "@/domains/custody/physical-command";
import { changeBottleForm, serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { markFrom, markRequest } from "@/domains/custody/service-sent";
import { stockTurnsSupported } from "@/domains/custody/stock-turn";
import { createDisposalCommand } from "@/domains/custody/write-off";
import { usePublishAssistantEntity } from "@/lib/pilot/assistant-entity";
import { bottleToAskAbout } from "./ask-bottle";
import { AvailabilityPanel } from "./availability-panel";
import { BottleHistory } from "./bottle-history";
import { readBottleHistory } from "./history-client-api";
import { LossesPanel } from "./losses/losses-panel";
import { OperationRecovery } from "./operation-recovery";
import type { VenueSelection } from "./physical-client-api";
import { ServiceActionForm, ServiceBottleCard, entryOutdated, type ServiceAction } from "./service-bottle-card";
import { ServiceBottleList } from "./service-bottle-list";
import { ServiceKeptEntries, entryHasDetails, entryWords } from "./service-kept-entries";
import { ServiceMore } from "./service-more-sections";
import { ServiceStorageControls, type ServiceNotice } from "./service-storage-controls";
import { serviceNamedBottles } from "./named-bottles";
import { StockWorkspaceLoader } from "./stock-workspace";
import { useServiceEditor } from "./use-service-editor";
import { usePhysicalOperation } from "./use-physical-operation";
import { useServiceSend } from "./use-service-send";
import { entrySummary, refsFor } from "./service-words";
import { AccessNote, useVenueAbility } from "./venue-access";
import { useWorkspaceAccess, useWorkspaceHidden } from "./workspace-access";
import { bottleCommand, entryAwaiting, entryComplete, entryMarked, entryRecorded } from "./write-off/entry-state";
import { leaveBlocker, markBlocker } from "./write-off/mark-blocker";
import { MarkPanel } from "./write-off/mark-panel";
import { bottleNamer, requestWords } from "./write-off/request-words";
import { UnansweredEntries } from "./write-off/unanswered-entries";
import { UnrecordedCheck } from "./write-off/unrecorded-check";
import { useFinishClearing } from "./write-off/use-finish-clearing";
import { useMarkAfterPour, useServiceSent } from "./write-off/use-service-sent";
import { COMP_FIRST, COMP_PRESS, COMP_UNSENT, COUNTED_SINCE, OPEN_BEHIND, OPEN_UNSAVED, RECORDING_OFF, RECORDING_OFF_KEPT, SETUP_TOO_MANY, TAB_WAITING, UNDO_REFUSED, markWords } from "./write-off/write-off-words";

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
  const [placementDirty, setPlacementDirty] = useState(true);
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
  const accessCurrent = useWorkspaceAccess();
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
  const outbox = useServiceSend({ actorUserId, scope: data.scope, editor, operation, accessCurrent, changed: () => kept.changed(), dropForm, tell: setFormNotice });
  const frozen = operation.pending || operation.busy || outbox.waiting || storageBlocked || readBehind;
  /** Without the browser's lock between tabs everything here can be read, and nothing recorded, settled or cleared. */
  const recordingOff = !stockTurnsSupported();
  const baseLocked = frozen || operation.blocked || recordingOff;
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
  const locked = baseLocked || placementDirty || !canAct || stockBehind || !!mark || !!kept.orphans.length || kept.unreadable;
  /** Sent, but no answer came back: it may already be recorded, so nothing may call it unsent. */
  const awaiting = !!draft && entryAwaiting(draft, proof);
  /** A recorded entry is still on this device. Only the last request proves it was recorded, so nothing that
      would replace that request is offered until the entry is cleared with Done. */
  const finishedEntry = Object.values(form.forms).some(entry => entryRecorded(entry, proof));
  const dirty = draft ? serviceFormMeaningful(draft) && !recorded : false;
  const activeDirty = dirty || operation.pending || !!mark || !!kept.orphans.length;
  const markNow = { readState, editorConflict: !!editor.editor.conflict, storageBlocked, recordingOff };
  const blocker = outbox.waiting ? TAB_WAITING : markBlocker({ ...markNow, ability: ability.state, operationBlocked: operation.blocked, otherPending: operation.pending && operation.journal?.request.action !== "comp", placementOpen: placementDirty });
  // A refresh that failed leaves the request it followed marked as busy, though nothing is being sent any more.
  const sending = operation.busy && readState !== "stale";
  const afterPour = useMarkAfterPour({ open: mark, stage, busy: sending, readState, blocker, send: markOnTheHouse });
  /** Changes with every confirmed entry, also one from another tab, so lists read before it can say they are behind. */
  const revision = operation.lastConfirmed;
  const canLeave = stage === "unsent" && !outbox.waiting && !sending && !afterPour.armed && !leaveBlocker(markNow);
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
    if (request) await outbox.send(request, { as: "new" });
  }
  async function leaveOrdinary() {
    if (!mark || !canLeave) return;
    await outbox.leaveOrdinary(mark);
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
    if (!chosen || locked || existing?.action === chosen) {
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
    if (!editor.current() || readBehind || storageBlocked) { setFormNotice({ message: storageBlocked ? OPEN_UNSAVED : OPEN_BEHIND, tone: "risk" }); statusRef.current?.focus(); return; }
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
    void outbox.send(operation.journal.request, { as: "check" });
  }
  function abandon() {
    if (editor.current() && !placementDirty) void outbox.discard(operation.snapshot?.raw ?? null);
  }
  async function submit() {
    if (outbox.submitting() || !editor.current() || !selected || !action || locked || recorded || entryOutdated(selected, draft) || !entryComplete(draft)) return;
    try {
      const operationKey = crypto.randomUUID();
      if (action === "write_off" || action === "sell_bottle") {
        const command = createDisposalCommand(draft?.bottle ?? selected.bottle, data.scope, action === "sell_bottle" ? { operationKey, kind: "sell_bottle" }
          : { operationKey, kind: "write_off", reason: draft?.writeOffReason, note: reason.trim() || null });
        await outbox.send({ version: 1, actorUserId, scope: data.scope, operationKey, action: "write_off", command }, { as: "new" });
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
      const recordedNow = await outbox.send({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey, action: "service", command }, { as: "new", mark: confirmedMark });
      // Only a pour this press recorded is marked without another one. After a retry or an access check, a person decides.
      if (confirmedMark && recordedNow) afterPour.arm(confirmedMark.operationKey);
    } catch { if (!editor.current()) return; setFormNotice({ message: "Check the entry: amounts are whole ml above zero and no more than what’s left, waste needs a reason, and only an empty bottle can be closed.", tone: "risk" }); }
  }
  async function undoHistory(request: PhysicalRequest) {
    if (!editor.current() || !selected || locked || dirty || finishedEntry || request.actorUserId !== actorUserId || !sameScope(request.scope, data.scope)
      || request.action !== "service" && request.action !== "write_off" || request.command.kind !== "undo" || request.command.bottleId !== selected.bottle.bottleId) return;
    await outbox.send(request, { as: "new" });
  }
  async function prepare(lotId: string) {
    if (!editor.current() || !canAct) return;
    if (locked || dirty || finishedEntry) { setFormNotice({ message: "Finish the current bottle entry before setting up more bottles.", tone: "risk" }); return; }
    if (data.lots.some(lot => lot.lotId === lotId && lot.packageCount > SETUP_MAX_BOTTLES)) { setFormNotice({ message: SETUP_TOO_MANY, tone: "risk" }); statusRef.current?.focus(); return; }
    await outbox.send({ version: 1, actorUserId: data.actorUserId, scope: data.scope,
      operationKey: crypto.randomUUID(), action: "materialize", command: { version: 1, lotId } }, { as: "new" });
  }
  const bottleName = bottleNamer(data.bottles, bottleRef), markOnCard = canAct && !!selected && !!markShown && markBottle === selectedId;
  const sentMark = kept.records.find(({ request }) => request.operationKey === operation.journal?.request.operationKey)?.mark;
  const markPanel = (name?: string) => mark && markShown ? <MarkPanel record={mark} stage={markShown} bottleName={name} sending={operation.busy && operation.journal?.request.action === "comp"} next={afterPour.armed && readState === "refreshing"} blocker={blocker} canLeave={canLeave} onMark={() => void markOnTheHouse()} onLeave={() => void leaveOrdinary()} /> : null;
  /** One place says it, and says it aloud: how the last entry went, and for a pour given away how its mark is going. */
  function recoveryNotice() {
    const { journal, notice } = operation, waiting = journal?.status === "prepared" || journal?.status === "uncertain";
    if (ability.state === "denied" && waiting) return journal.request.action === "comp" ? "The pour is recorded. Marking it as on the house needs Service access." : "We couldn’t confirm this entry was recorded, and sending it again needs Service access. It is kept on this device.";
    if (recordingOff && journal && journal.status !== "confirmed") return RECORDING_OFF_KEPT;
    if (undoRefusal) return `Not undone. ${undoRefusal.words}`;
    if (stage === "unsent" && !sending) return `${COMP_UNSENT} ${afterPour.armed && readState === "refreshing" ? "Stock is reloading, then it’s marked." : blocker ?? COMP_PRESS}`;
    if (placementDirty) return "A place change is still open under “Places and moving bottles”. Finish or clear it before recording pours.";
    return notice;
  }
  const undoLocked = recordingOff ? RECORDING_OFF : readBehind ? "Refresh stock above before undoing an entry." : placementDirty ? "Finish or clear the open place change before undoing an entry."    : mark ? COMP_FIRST : operation.busy ? "An entry is being sent." : operation.pending || kept.orphans.length ? "Settle the last entry above before undoing an earlier one." : "Finish or clear the entry above before undoing an earlier one.";
  const lastRequest = operation.journal?.request;
  const confirmedMarkWords = operation.journal?.status === "confirmed" && lastRequest?.action === "comp" ? `${lastRequest.command.amountMl} ml pour from ${bottleName(lastRequest.command.bottleId)}, on the house (${markWords(lastRequest.command)})` : "";
  const asked = operation.journal ? requestWords(operation.journal.request, data, bottleRef, sentMark) : "", rejectedRaw = operation.snapshot?.raw ?? null;
  const recoveryBlocked = recordingOff || outbox.waiting || operation.blocked || placementDirty || storageBlocked || readBehind;
  useFinishClearing(operation.snapshot, !recoveryBlocked && !operation.busy, raw => void outbox.finishClearing(raw));
  const setupLots = data.lots.filter((lot) => lot.materializedCount === 0 && lot.packageCount > 0);
  return <div className="space-y-lg">
    <header><AvailabilityPanel data={data} refresh={refresh} readState={readState}><h2 className="break-words text-control text-grey">At <span className="font-medium text-ink">{data.context.venueName}</span> · {data.context.businessName}</h2></AvailabilityPanel></header>
    <AccessNote ability={ability} task="service" viewOnly selection={selection} />
    {recordingOff && canAct ? <p role="status" className="rounded-card border border-risk-ink bg-surface p-md text-control text-risk-ink">{RECORDING_OFF}</p> : null}
    {canAct || ability.state === "denied" ? <ServiceKeptEntries forms={form.forms} selectedId={selectedId} denied={!canAct} sent={proof} bottles={data.bottles} refText={bottleRef} disabled={frozen}
      onRemove={id => { removeEntry(id); statusRef.current?.focus(); }} /> : null}
    <OperationRecovery journal={operation.journal} summary={last && lastRow ? entrySummary(last, lastRow.identity.wineName) : confirmedMarkWords} asked={asked} busy={operation.busy} blocked={recoveryBlocked} retryBlocked={!canAct}
      focusAfter={selectedId ? [`bottle-result-${selectedId}`, `bottle-form-${selectedId}`] : undefined}
      notice={recoveryNotice()} retry={retry} abandon={abandon} finish={() => void outbox.finishClearing(rejectedRaw)} />
    {canAct && operation.journal?.rejected && !operation.journal.clearing && operation.snapshot ? <UnrecordedCheck key={operation.snapshot.raw} request={operation.journal.request} sentAt={operation.journal.sentAt} onStartWait={() => void outbox.startWait(rejectedRaw)} words={asked} disabled={operation.busy || recoveryBlocked}
      read={bottleId => readBottleHistory(actorUserId, { actorId, tenantId, venueId }, bottleId)} onFound={async receipt => { await outbox.settleFound(rejectedRaw, receipt); statusRef.current?.focus(); }} onClear={async (known, lookedAt) => { await outbox.clearUnrecorded(rejectedRaw, known, lookedAt); statusRef.current?.focus(); }} /> : null}
    {mark && markShown && !markOnCard ? markPanel(bottleName(markBottle!)) : null}
    <UnansweredEntries orphans={kept.orphans} words={({ request, mark: own }) => requestWords(request, data, bottleRef, own)} unreadable={kept.unreadable} disabled={operation.busy || outbox.waiting || recordingOff} checkDisabled={frozen || operation.blocked || recordingOff || !canAct || placementDirty}
      onCheck={request => void outbox.send(request, { as: "check" })} onClear={() => void outbox.clearUnreadable().then(() => statusRef.current?.focus())} />
    {canAct ? <ServiceBottleList bottles={data.bottles} selected={selected ?? null} hasDraft={dirty && !awaiting} query={query} onQuery={setQuery} setupWaiting={setupLots.length > 0} renderCard={(row) => <ServiceBottleCard key={row.bottle.bottleId} row={row} refText={bottleRef(row.bottle.bottleId)} selected={selectedId === row.bottle.bottleId} canAct={canAct}
      quickDisabled={frozen} recordingOff={recordingOff} undoable={!!reversible && selectedId === row.bottle.bottleId} onPick={chosen => pick(row.bottle.bottleId, chosen)}>
      {selected && selected.bottle.bottleId === row.bottle.bottleId ? <>
        {markOnCard ? markPanel()
        : <ServiceActionForm key={selectedId} row={selected} draft={draft} recorded={recorded} marked={!!draft && entryMarked(draft, proof)} awaiting={awaiting} stockBehind={stockBehind} locked={locked} busy={operation.busy && !readBehind} undoTarget={reversible} clearDisabled={frozen} onChange={update} onSubmit={() => void submit()} onClear={() => { removeEntry(selected.bottle.bottleId); document.getElementById(`bottle-card-${selectedId}`)?.focus(); }} />}
        <div className="mt-sm"><ActionIsland key={`${selectedId}:${historyFor === selectedId ? history.turn : 0}`} defaultOpen={historyFor === selectedId} label="Bottle history" title="This bottle’s history" dirty={operation.pending}><BottleHistory actorUserId={actorUserId} scope={data.scope} bottleId={selected.bottle.bottleId} shown={selected} revision={revision} refusedUndos={refusedUndos} locked={locked || dirty || finishedEntry} lockedReason={undoLocked} onUndo={undoHistory} /></ActionIsland></div>
      </> : null}</ServiceBottleCard>} /> : null}
    <p ref={statusRef} tabIndex={-1} role="status" className={`text-control ${formNotice.tone === "risk" ? "text-risk-ink" : "text-ink-soft"}`}>{outbox.waiting ? TAB_WAITING : (!formNotice.urgent && editor.recoveryNotice) || ((recorded || awaiting) && formNotice.message === SAVED ? "" : formNotice.message)}</p>
    <ServiceStorageControls editor={editor} storageBlocked={storageBlocked} disabled={readBehind} onNotice={setFormNotice} />
    <ServiceMore data={data} canAct={canAct} viewOnly={ability.state === "denied"} setupLots={setupLots} setupDisabled={locked || dirty || finishedEntry} setupHint={dirty || finishedEntry ? "Finish or clear the bottle entry above first." : ""} onPrepare={lotId => void prepare(lotId)} onChooseFinished={canAct ? pickFinished : undefined} revision={revision}
      places={{ selected: selected ?? null, choices: canAct ? null : data.bottles.filter(row => row.bottle.status === "sealed"), onChoose: id => pick(id), refText: bottleRef, getServiceWork: editor.getServiceWork, locked: baseLocked || anyServiceDraft, lockedHint: recordingOff ? RECORDING_OFF : anyServiceDraft ? "A bottle entry is still open above. Finish or clear it, or press Done if it’s saved, and then you can change places." : "", onCommitted: refresh, onDirty: setPlacementDirty, needsAttention: placementDirty && (operation.pending || anyServiceDraft) }} />
    <LossesPanel revision={revision} key={`losses:${actorUserId}:${actorId}:${tenantId}:${venueId}`} actorUserId={actorUserId} scope={data.scope} />
  </div>;
}
