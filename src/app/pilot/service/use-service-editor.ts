"use client";
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CustodyScope } from "@/domains/custody/contract";
import type { LocalServiceWork } from "@/domains/custody/workflow-admission";
import { readServiceFormSnapshot, saveServiceFormAgainst, serviceFormKey, serviceFormMeaningful, type ServiceForm, type ServiceFormSnapshot } from "@/domains/custody/service-form";
import { readPhysicalJournalSnapshot } from "@/domains/custody/physical-recovery";
import { sentCommand } from "./service-disposal";
import { entrySettledBy } from "./service-kept-entries";
import { useWorkspaceAccess } from "./workspace-access";
import { operationStorage } from "./use-physical-operation";

type Identity = Readonly<{ actorUserId: string; scope: CustodyScope }>;
type Editor = Readonly<{ identity: Identity; generation: number; revision: number; form: ServiceForm;
  snapshot: ServiceFormSnapshot | null; status: "recovering" | "ready" | "unsaved" | "unavailable"; conflict?: boolean }>;

/** Whether taking over the stored record would change an entry still being filled in here. One the server has
    already confirmed is finished, and so is one for a bottle since written off or sold whole, so replacing it loses nothing. */
function interruptsEntry(shown: ServiceForm, stored: ServiceForm | null, identity: Identity): boolean {
  const id = shown.selectedId, mine = id ? shown.forms[id] : undefined;
  if (!id || !mine || !serviceFormMeaningful(mine)) return false;
  if (stored?.selectedId === id && JSON.stringify(stored.forms[id]) === JSON.stringify(mine)) return false;
  try {
    const journal = readPhysicalJournalSnapshot(operationStorage(), identity.actorUserId, identity.scope, "service").journal;
    return !(journal?.status === "confirmed" && entrySettledBy(mine, sentCommand(journal.request)));
  } catch { return true; } // Nothing proves it was recorded, so it is still an entry being filled in.
}

/** The displayed form and its original minted storage token commit together. */
export function useServiceEditor(actorUserId: string, scope: CustodyScope) {
  const accessCurrent = useWorkspaceAccess();
  const { actorId, tenantId, venueId } = scope;
  const identity = useMemo<Identity>(() => ({ actorUserId, scope: { actorId, tenantId, venueId } }), [actorUserId, actorId, tenantId, venueId]);
  const empty = useMemo<ServiceForm>(() => ({ version: 1, actorUserId, scope: identity.scope, selectedId: null, forms: {} }), [identity, actorUserId]);
  const [editor, setEditor] = useState<Editor>(() => ({ identity, generation: 0, revision: 0, form: empty, snapshot: null, status: "recovering" }));
  const [adoptions, setAdoptions] = useState(0);
  /** How many of those takeovers were this window loading the stored entries itself. */
  const [reloads, setReloads] = useState(0);
  const generation = useRef(0), active = useRef<{ identity: Identity; generation: number } | null>(null);
  const permission = useRef<Editor | null>(null);
  const recoverable = useRef<Editor | null>(null);
  useLayoutEffect(() => {
    const current = { identity, generation: ++generation.current };
    active.current = current; permission.current = null; recoverable.current = null;
    return () => { permission.current = null; recoverable.current = null; active.current = null; generation.current++; };
  }, [identity]);
  useLayoutEffect(() => {
    const isCurrent = active.current?.identity === editor.identity && active.current.generation === editor.generation;
    if (isCurrent && editor.status === "ready" && editor.snapshot) permission.current = editor;
    if (isCurrent && (editor.status === "unsaved" || editor.status === "unavailable")) recoverable.current = editor;
    return () => {
      if (permission.current === editor) permission.current = null;
      if (recoverable.current === editor) recoverable.current = null;
    };
  }, [editor]);
  useEffect(() => {
    const current = active.current;
    if (!current || current.identity !== identity) return;
    let recovered: Editor;
    try {
      const snapshot = readServiceFormSnapshot(operationStorage(), actorUserId, identity.scope);
      recovered = { ...current, revision: 0, form: snapshot.value ?? empty, snapshot, status: "ready" };
    } catch { recovered = { ...current, revision: 0, form: empty, snapshot: null, status: "unavailable" }; }
    // No writable snapshot/ref is published before this complete payload commits.
    startTransition(() => setEditor(recovered));
  }, [identity, actorUserId, empty]);
  // Another window on this device shares these entries. An idle window follows what was saved there. One with an
  // unfinished entry keeps it on screen and says so; it can't save or send over the other window's record.
  useEffect(() => {
    const key = serviceFormKey(actorUserId, identity.scope);
    const adopt = (event: StorageEvent) => {
      const shown = permission.current;
      if (event.key !== null && event.key !== key || !shown || shown.identity !== identity) return;
      try {
        const snapshot = readServiceFormSnapshot(operationStorage(), actorUserId, identity.scope);
        if (snapshot.raw === shown.snapshot?.raw) return;
        permission.current = null;
        if (interruptsEntry(shown.form, snapshot.value, identity)) { setEditor({ ...shown, revision: shown.revision + 1, status: "unsaved", conflict: true }); return; }
        setAdoptions(count => count + 1);
        setEditor({ ...shown, revision: shown.revision + 1, form: snapshot.value ?? empty, snapshot });
      } catch { /* The next save still compares with what is stored and refuses. */ }
    };
    window.addEventListener("storage", adopt); return () => window.removeEventListener("storage", adopt);
  }, [identity, actorUserId, empty]);
  function current() {
    return accessCurrent() && permission.current === editor && editor.identity === identity && active.current?.identity === identity
      && active.current.generation === editor.generation && editor.status === "ready" && editor.snapshot !== null;
  }
  function canRecover() {
    return accessCurrent() && recoverable.current === editor && editor.identity === identity
      && active.current?.identity === identity && active.current.generation === editor.generation
      && (editor.status === "unsaved" || editor.status === "unavailable");
  }
  function save(next: ServiceForm): "saved" | "unsaved" | "blocked" {
    if (!current() || !editor.snapshot) return "blocked";
    permission.current = null;
    const snapshot = saveServiceFormAgainst(operationStorage(), editor.snapshot, next);
    setEditor({ ...editor, revision: editor.revision + 1, form: next, snapshot: snapshot ?? editor.snapshot, status: snapshot ? "ready" : "unsaved" });
    return snapshot ? "saved" : "unsaved";
  }
  function reload(): "ready" | "unavailable" | "blocked" {
    if (!canRecover()) return "blocked";
    let snapshot: ServiceFormSnapshot;
    // What is on screen may be the only copy of an entry, so it stays until its replacement has been read.
    try { snapshot = readServiceFormSnapshot(operationStorage(), actorUserId, identity.scope); } catch { return "unavailable"; }
    recoverable.current = null;
    setReloads(count => count + 1);
    setAdoptions(count => count + 1); // Taking the stored entries over is a takeover, whether or not another window announced it.
    setEditor({ ...editor, revision: editor.revision + 1, form: snapshot.value ?? empty, snapshot, status: "ready", conflict: false });
    return "ready";
  }
  function retry(): "saved" | "unsaved" | "unavailable" | "blocked" {
    if (!canRecover() || editor.conflict) return "blocked";
    if (editor.status === "unavailable") return reload() === "ready" ? "saved" : "unavailable";
    recoverable.current = null;
    const snapshot = editor.snapshot ? saveServiceFormAgainst(operationStorage(), editor.snapshot, editor.form) : null;
    setEditor({ ...editor, revision: editor.revision + 1, snapshot: snapshot ?? editor.snapshot, status: snapshot ? "ready" : "unsaved" });
    return snapshot ? "saved" : "unsaved";
  }
  function getServiceWork(): LocalServiceWork {
    return current() ? { form: editor.form, failedSave: false } : { form: null, failedSave: true };
  }
  const matched = editor.identity === identity;
  return { editor, adoptions, reloads, form: matched ? editor.form : empty, ready: matched && editor.status === "ready", current, save, retry, reload, getServiceWork,
    recoveryNotice: matched && editor.status === "unavailable" ? "Saved entries on this device couldn’t be read, so nothing new can be sent. Reload the page."
      : matched && editor.conflict ? "These entries were changed in another window on this device, so what’s shown here can’t be saved or sent. Load the other window’s entries, then check them." : "" };
}
