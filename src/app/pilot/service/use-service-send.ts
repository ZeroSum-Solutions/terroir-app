"use client";

import { useEffect, useRef, useState } from "react";
import type { CustodyScope } from "@/domains/custody/contract";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { unresolved, type ClearReason } from "@/domains/custody/service-attempts";
import type { BottleForm } from "@/domains/custody/service-form";
import { clearUnreadableSent, closeMark, dropRefusedSent, keepSent, markRequest, markState, noteAttempt, readSent, syncSent, takeBackSent, unanswered, type SentMark, type SentRecord } from "@/domains/custody/service-sent";
import { takeStockTurn } from "@/domains/custody/stock-turn";
import { assertWorkflowAdmissionCurrent, captureWorkflowAdmission, verifyWorkflowAdmissionDigests } from "@/domains/custody/workflow-admission";
import type { ServiceNotice } from "./service-storage-controls";
import { operationStorage, type usePhysicalOperation } from "./use-physical-operation";
import type { useServiceEditor } from "./use-service-editor";
import { bottleCommand, entryIsRecord, entryMatchesCommand } from "./write-off/entry-state";
import { sentStorage } from "./write-off/use-service-sent";
import { ALREADY_SENT, COMP_ALREADY_CLOSED, COMP_ALREADY_LEFT, COMP_LEAVE_FAILED, COMP_LEAVE_LATE, COMP_LEFT, NOT_CLEARED, NOT_KEPT, NOT_KEPT_CHANGE, NOT_SENT, OTHER_SENT, RECORDING_OFF, SETTLED_ELSEWHERE, TAB_BUSY, TAB_BUSY_KEPT, TAB_CHANGED, TAB_CHANGED_KEPT, UNREADABLE_CLEARED, UNREADABLE_SENT } from "./write-off/write-off-words";

const same = (a: PhysicalRequest | undefined, b: PhysicalRequest) => !!a && canonicalPhysicalRequest(a) === canonicalPhysicalRequest(b);
const SHOW_WAIT_MS = 250;
/** `new`: a person confirmed it just now. `check`: it was sent before and has no answer. */
export type SendAs = { as: "new"; mark?: SentMark } | { as: "check" };

/**
 * The only way a service entry leaves this device, and the only way one that isn't recorded is let go. Every step looks
 * at what is stored now and changes it while holding the stock turn, so what another tab did is seen first.
 */
export function useServiceSend({ actorUserId, scope, editor, operation, accessCurrent, changed, dropForm, tell }: {
  actorUserId: string; scope: CustodyScope; editor: ReturnType<typeof useServiceEditor>; operation: ReturnType<typeof usePhysicalOperation>; accessCurrent: () => boolean;
  /** The records on this device may have changed. */ changed: () => void; /** Removes the entry that still says this. False when it couldn't be. */ dropForm: (isIt: (entry: BottleForm) => boolean) => boolean;
  tell: (notice: ServiceNotice) => void;
}) {
  const latest = useRef({ editor, operation, dropForm });
  useEffect(() => { latest.current = { editor, operation, dropForm }; });
  // Held for the access it started under: once stock is read again, an answer still on its way no longer holds up a retry.
  const running = useRef<(() => boolean) | null>(null);
  const submitting = () => running.current?.() === true;
  /** Another tab has kept this one waiting long enough to say so. */
  const [waiting, setWaiting] = useState(false);
  async function takeTurn() {
    const slow = setTimeout(() => setWaiting(true), SHOW_WAIT_MS);
    try { return await takeStockTurn(actorUserId, scope); } finally { clearTimeout(slow); setWaiting(false); }
  }
  const risk = (message: string) => tell({ message, tone: "risk" });

  async function send(request: PhysicalRequest, how: SendAs): Promise<boolean | void> {
    if (submitting() || !editor.current()) return;
    const lock = accessCurrent, storage = sentStorage(), comp = request.action === "comp", fresh = how.as === "new";
    running.current = lock;
    let mine = false, left = false, why = "";
    const captured = editor.editor, token = captured.snapshot;
    const turn = await takeTurn();
    try {
      if (!editor.current()) return;
      if (turn.state !== "held") return risk(turn.state === "busy" ? TAB_BUSY : RECORDING_OFF);
      if (!token) throw new Error("service_form_unavailable");
      const now = operation.adopt();
      if (!now) return risk(NOT_KEPT);
      const held = same(now.journal?.request, request), open = unresolved(now.journal);
      let sentBefore = 0;
      if (fresh) {
        if (held) return risk(open ? ALREADY_SENT : SETTLED_ELSEWHERE);
        if (now.journal && now.journal.status !== "confirmed") return risk(OTHER_SENT);
        if (now.recorded || now.changed && !comp) return risk(TAB_CHANGED);
      } else {
        // The entry shown now gives up the journal's place, so its answer is copied first or nothing is sent.
        let kept: SentRecord[];
        try { kept = syncSent(storage, actorUserId, scope).records; } catch { return risk(NOT_KEPT); }
        const record = kept.find(item => same(item.request, request));
        if (held ? !open : !record || !unanswered(record)) return risk(SETTLED_ELSEWHERE);
        if (!held && now.journal && now.journal.status !== "confirmed") return risk(OTHER_SENT);
        if (now.recorded) return risk(TAB_CHANGED);
        sentBefore = record ? record.attempt ?? 1 : 0;
      }
      /** A mark leaves for the first time only while nobody has decided about it. */
      const markable = () => {
        const state = comp && fresh ? markState(storage, request) : "open";
        if (state !== "open") why = state === "left" ? COMP_ALREADY_LEFT : state === "failed" ? NOT_KEPT : COMP_ALREADY_CLOSED;
        return state === "open";
      };
      if (!markable()) return risk(why);
      const makeFrame = (outgoing: PhysicalRequest) => ({ workflow: "service" as const, actorUserId, scope, generation: captured.generation, editorRevision: captured.revision, request: outgoing,
        form: captured.form, failedSave: captured.status !== "ready", formsRaw: token.raw });
      const admission = captureWorkflowAdmission(operationStorage(), makeFrame(request));
      await verifyWorkflowAdmissionDigests(admission);
      if (!editor.current()) return;
      if (fresh && !comp) {
        const result = keepSent(storage, request, how.mark);
        mine = result === "kept";
        if (!mine) return risk(result === "again" ? ALREADY_SENT : result === "other" ? OTHER_SENT : result === "unreadable" ? UNREADABLE_SENT : NOT_KEPT);
      }
      const recordedNow = await operation.submit(request, undefined, (outgoing, pending) => {
        if (!editor.current() || !same(outgoing, request) || pending.raw === null || !markable()) return false;
        assertWorkflowAdmissionCurrent(admission, operationStorage(), makeFrame(outgoing), pending.raw);
        const noted = comp ? "noted" : noteAttempt(storage, request, pending.journal!.attempt!);
        // An entry from before records were kept has only the journal. One kept just now must still be there.
        if (noted === "failed" || noted === "missing" && fresh) { why = NOT_KEPT; return false; }
        left = true; turn.release();
        return true;
      }, sentBefore);
      if (!left && editor.current()) risk(why || NOT_SENT);
      return recordedNow;
    } catch { if (editor.current()) risk("Something changed in another tab. Reload the page before sending; your entries are kept."); }
    finally { if (mine && !left) takeBackSent(storage, request); turn.release(); if (running.current === lock) running.current = null; changed(); }
  }

  /** Runs one change to what is kept, in turn. Nothing is changed when another tab got there first. */
  async function inTurn(change: () => void) {
    if (submitting() || !editor.current()) return;
    const lock = accessCurrent; running.current = lock;
    const turn = await takeTurn();
    try { if (!latest.current.editor.current()) return; if (turn.state === "held") change(); else risk(turn.state === "busy" ? TAB_BUSY_KEPT : RECORDING_OFF); }
    catch { risk(NOT_CLEARED); }
    finally { turn.release(); if (running.current === lock) running.current = null; changed(); }
  }
  /** The stored entry is still exactly the one the person was looking at. */
  function unchanged(raw: string | null) {
    const now = latest.current.operation.adopt();
    if (!now) { risk(NOT_CLEARED); return null; }
    if (now.raw !== raw || !now.journal) { risk(SETTLED_ELSEWHERE); return null; }
    // Stock is being read again for what the other tab recorded, and nothing is let go on old stock.
    if (now.recorded) { risk(TAB_CHANGED_KEPT); return null; }
    return now.journal;
  }
  /** Lets go of an entry in fixed steps: the decision, its form, its record, and the journal last. Each can be done again after a stop halfway. */
  function letGo(raw: string | null, why?: ClearReason, lookedAt?: number) {
    const journal = unchanged(raw);
    if (!journal) return;
    if (!journal.clearing && (!why || !latest.current.operation.startClearing(why, lookedAt))) return risk(NOT_CLEARED);
    const { request } = journal, storage = sentStorage(), { records } = readSent(storage, actorUserId, scope);
    if (request.action === "comp") {
      const record = records.find(item => same(markRequest(item) ?? undefined, request));
      if (record) {
        if (!latest.current.dropForm(entry => entryIsRecord(entry, record))) return;
        if (closeMark(storage, record, "refused") !== "closed") return risk(NOT_CLEARED);
      }
    } else {
      const record = records.find(item => same(item.request, request)), command = bottleCommand({ request } as Parameters<typeof bottleCommand>[0]);
      if (!latest.current.dropForm(entry => record ? entryIsRecord(entry, record) : !entry.comp && entryMatchesCommand(entry, command))) return;
      if (!dropRefusedSent(storage, request)) return risk(NOT_CLEARED);
    }
    latest.current.operation.finishClearing();
  }
  return { submitting, waiting, send,
    /** After a definite refusal. */
    discard: (raw: string | null) => inTurn(() => letGo(raw, "refused")),
    /** After a person confirmed that an entry the server won't check isn't recorded, or that the history has it with another result. */
    clearUnrecorded: (raw: string | null, recorded: boolean, lookedAt: number) => inTurn(() => letGo(raw, recorded ? "recorded" : "absent", lookedAt)),
    startWait: (raw: string | null) => inTurn(() => { if (unchanged(raw) && !latest.current.operation.startWait()) risk(NOT_KEPT_CHANGE); }),
    /** Only finishes what a person decided before, perhaps before a reload. */
    finishClearing: (raw: string | null) => inTurn(() => letGo(raw)),
    settleFound: (raw: string | null, receipt: unknown) => inTurn(() => { if (unchanged(raw) && !latest.current.operation.settleFound(receipt)) risk(NOT_KEPT); }),
    clearUnreadable: () => inTurn(() => tell(clearUnreadableSent(sentStorage(), actorUserId, scope) ? { message: UNREADABLE_CLEARED, tone: "retained" } : { message: "This device couldn’t clear it. Try again, or reload the page.", tone: "risk" })),
    /** A clear choice of its own. It ends the mark on this device; the pour stays recorded. */
    leaveOrdinary: (record: SentRecord) => inTurn(() => {
      if (latest.current.operation.adopt()?.recorded) return risk(TAB_CHANGED_KEPT);
      const result = closeMark(sentStorage(), record, "left");
      if (result === "closed") { latest.current.dropForm(entry => entryIsRecord(entry, record)); tell({ message: COMP_LEFT, tone: "retained" }); }
      else risk(result === "sent" ? COMP_LEAVE_LATE : COMP_LEAVE_FAILED);
    }) };
}
