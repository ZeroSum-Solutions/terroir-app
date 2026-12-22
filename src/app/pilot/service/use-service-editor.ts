"use client";
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CustodyScope } from "@/domains/custody/contract";
import type { LocalServiceWork } from "@/domains/custody/workflow-admission";
import { readServiceFormSnapshot, saveServiceFormAgainst, serviceFormKey, type ServiceForm, type ServiceFormSnapshot } from "@/domains/custody/service-form";
import { useWorkspaceAccess } from "./workspace-access";
import { operationStorage } from "./use-physical-operation";

type Identity = Readonly<{ actorUserId: string; scope: CustodyScope }>;
type Editor = Readonly<{ identity: Identity; generation: number; revision: number; form: ServiceForm;
  snapshot: ServiceFormSnapshot | null; status: "recovering" | "ready" | "unsaved" | "unavailable" }>;

/** The displayed form and its original minted storage token commit together. */
export function useServiceEditor(actorUserId: string, scope: CustodyScope) {
  const accessCurrent = useWorkspaceAccess();
  const { actorId, tenantId, venueId } = scope;
  const identity = useMemo<Identity>(() => ({ actorUserId, scope: { actorId, tenantId, venueId } }), [actorUserId, actorId, tenantId, venueId]);
  const empty = useMemo<ServiceForm>(() => ({ version: 1, actorUserId, scope: identity.scope, selectedId: null, forms: {} }), [identity, actorUserId]);
  const [editor, setEditor] = useState<Editor>(() => ({ identity, generation: 0, revision: 0, form: empty, snapshot: null, status: "recovering" }));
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
  // Another window on this device shares these entries. Everything shown by a ready editor is already saved, so
  // taking over the newer record loses nothing; an unsaved or unreadable editor is left alone for its own recovery.
  useEffect(() => {
    const key = serviceFormKey(actorUserId, identity.scope);
    const adopt = (event: StorageEvent) => {
      const shown = permission.current;
      if (event.key !== null && event.key !== key || !shown || shown.identity !== identity) return;
      try {
        const snapshot = readServiceFormSnapshot(operationStorage(), actorUserId, identity.scope);
        if (snapshot.raw === shown.snapshot?.raw) return;
        permission.current = null;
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
    recoverable.current = null;
    try {
      const snapshot = readServiceFormSnapshot(operationStorage(), actorUserId, identity.scope);
      setEditor({ ...editor, revision: editor.revision + 1, form: snapshot.value ?? empty, snapshot, status: "ready" });
      return "ready";
    } catch {
      setEditor({ ...editor, revision: editor.revision + 1, form: empty, snapshot: null, status: "unavailable" });
      return "unavailable";
    }
  }
  function retry(): "saved" | "unsaved" | "unavailable" | "blocked" {
    if (!canRecover()) return "blocked";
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
  return { editor, form: matched ? editor.form : empty, ready: matched && editor.status === "ready", current, save, retry, reload, getServiceWork,
    recoveryNotice: matched && editor.status === "unavailable" ? "Saved entries on this device couldn’t be read, so nothing new can be sent. Reload the page." : "" };
}
