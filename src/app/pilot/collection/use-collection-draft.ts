"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CollectionRequest, CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { collectionStorageKey, readCollectionJournal } from "@/domains/pilot/collection/recovery";
import { blankForm, catchUpEntries, isEmpty, mergeRecorded, passedEntries, readSavedForm, recordedEntry, sameValues, takeEntries, withoutRecorded, writeSavedForm, type CollectionForm, type RecordedEntry } from "./collection-draft";
import { collectionDraftRepairFailure, preserveAndResetCollectionDraft } from "./draft-repair";

const FULL = "This device can’t save your changes, so nothing can be sent.";
const UNREADABLE = "The form saved on this device can’t be read. Check again, or keep a copy and start fresh. Nothing was sent.";
const REFUSED = "This entry was refused, so it wasn’t recorded. What you typed is kept. Check it before you send it again.";
export const KEPT = "Recorded. What was typed since is kept, so check it before you add it.";
/** What saving did. Only "saved" means this device now holds the form that is shown. */
type Saved = { state: "saved"; form: CollectionForm; cleared: boolean; kept: boolean; newer: boolean } | { state: "full" | "asked" | "unreadable" | "closed" };

/**
 * The form this window shows and the one saved on this device, which other windows change too. Every save reads the saved
 * form first. A window with nothing unsaved takes a newer form. One with unsaved typing keeps both and asks.
 */
export function useCollectionDraft({ data, confirmed, rejected, repairLocked, accessCurrent }: {
  data: CollectionWorkspace; confirmed: CollectionRequest | null; rejected: CollectionRequest | null; repairLocked: boolean; accessCurrent: () => boolean;
}) {
  const [draft, setDraft] = useState<CollectionForm>(() => ({ ...blankForm(), recorded: [] }));
  const [notice, setNotice] = useState("");
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const [hasUnreadableRaw, setHasUnreadableRaw] = useState(false);
  const [other, setOther] = useState<{ raw: string; form: CollectionForm } | null>(null);
  /** The question about two versions is open. Every save then compares with what is stored now, even if it was changed back. */
  const asking = useRef(false);
  const ask = useCallback((version: { raw: string; form: CollectionForm } | null) => { asking.current = version !== null; setOther(version); }, []);
  const [repairBusy, setRepairBusy] = useState(false);
  const repairController = useRef<AbortController | null>(null);
  const unreadableRaw = useRef<string | undefined>(undefined);
  const mine = useRef(draft);
  /** The saved form as this window last read or wrote it. */
  const saved = useRef<{ raw: string | null; form: CollectionForm }>({ raw: null, form: draft });
  /** This window has a change that isn't saved. Taking out what was recorded isn't one: that is done again after a reload. */
  const unsaved = useRef(false);
  const [typing, setTyping] = useState(false);
  const mark = useCallback((value: boolean) => { unsaved.current = value; setTyping(value); }, []);
  /** Entries this window saw recorded. They count as finished only once a form without them is saved. */
  const seen = useRef<RecordedEntry[]>([]);
  /** Ids this window saw refused. Their entries stay, under the next id. */
  const refused = useRef<string[]>([]);
  const key = `${collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId)}:form`;
  const { actorUserId, scope: { actorId, tenantId } } = data;
  const read = useCallback((raw: string) => readSavedForm(localStorage, key, raw, () => {
    try { const journal = readCollectionJournal(localStorage, { actorUserId, scope: { actorId, tenantId } }); return journal && journal.status !== "rejected" ? journal.request : null; } catch { return null; }
  }), [key, actorUserId, actorId, tenantId]);
  const show = useCallback((form: CollectionForm) => { mine.current = form; setDraft(form); }, []);
  /** Something here still has to be sorted out, so the saved form isn't read over it. Known at once, not after the next render. */
  const waiting = useRef(false);
  const block = useCallback((value: boolean) => { waiting.current = value; setBlocked(value); }, []);
  const cannotRead = useCallback((raw: string | null) => {
    unreadableRaw.current = raw ?? undefined; setHasUnreadableRaw(raw !== null); setUnreadable(true); block(true); setReady(false); ask(null); setNotice(UNREADABLE);
  }, [ask, block]);
  const readable = useCallback(() => { unreadableRaw.current = undefined; setHasUnreadableRaw(false); setUnreadable(false); setReady(true); }, []);
  const works = useCallback(() => { readable(); block(false); ask(null); }, [ask, block, readable]);
  const cannotSave = useCallback(() => { readable(); ask(null); block(true); setNotice(FULL); }, [ask, block, readable]);

  const save = useCallback((patch: Partial<CollectionForm> = {}): Saved => {
    if (!accessCurrent()) return { state: "closed" };
    if (Object.keys(patch).length) mark(true);
    const wanted = { ...mine.current, ...patch };
    show(wanted);
    let raw: string | null, newer: CollectionForm | null = null;
    try { raw = localStorage.getItem(key); } catch { cannotSave(); return { state: "full" }; }
    if (raw !== null && (asking.current || raw !== saved.current.raw)) {
      try {
        const found = read(raw);
        if (!found.kept) { cannotSave(); return { state: "full" }; }
        raw = found.raw; newer = found.form;
      } catch { cannotRead(raw); return { state: "unreadable" }; }
    }
    const recorded = mergeRecorded(newer?.recorded ?? [], wanted.recorded, seen.current);
    const passed = newer ? passedEntries(saved.current.form, newer) : [];
    const strip = (form: CollectionForm) => { const rest = withoutRecorded(form, [...passed, ...recorded], refused.current); return { ...rest, form: { ...rest.form, recorded } }; };
    let next = strip(wanted), changed = false;
    if (raw !== null && newer) {
      const theirs = strip(newer), before = strip(saved.current.form).form;
      changed = !sameValues(theirs.form, before);
      next = { ...next, form: catchUpEntries(next.form, theirs.form) };
      if (!unsaved.current) next = theirs;
      else if ((changed || asking.current) && !sameValues(theirs.form, next.form)) {
        show(next.form); readable(); ask({ raw, form: theirs.form }); block(true);
        setNotice("This form was changed in another window. Choose which version to keep. Nothing was sent.");
        return { state: "asked" };
      } else next = { ...next, form: takeEntries(next.form, before, theirs.form) };
    }
    const written = writeSavedForm(localStorage, key, raw, next.form);
    show(written?.form ?? next.form);
    if (!written) { cannotSave(); return { state: "full" }; }
    saved.current = written; mark(false); works();
    return { state: "saved", ...next, newer: changed };
  }, [accessCurrent, ask, block, cannotRead, cannotSave, key, mark, read, readable, show, works]);

  const load = useCallback(() => {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
      const found = raw === null ? { raw, form: { ...blankForm(), recorded: [] }, kept: true } : read(raw);
      saved.current = found; show(found.form);
      if (!found.kept) { cannotSave(); return false; }
      works(); return true;
    } catch { cannotRead(raw); return false; }
  }, [cannotRead, cannotSave, key, read, show, works]);
  useEffect(() => {
    const entry = confirmed && recordedEntry(confirmed);
    if (!ready || !entry || !accessCurrent()) return;
    const known = () => [...seen.current, ...mine.current.recorded].some(item => item.id === entry.id);
    if (known()) return;
    queueMicrotask(() => {
      if (!accessCurrent() || known()) return;
      seen.current = mergeRecorded(seen.current, [entry]);
      const result = save();
      if (result.state === "full") setNotice("Your change is recorded, but this device can’t save the form. Fix that before the next change.");
      if (result.state !== "saved") return;
      if (result.kept) setNotice(KEPT);
      else if (result.newer) setNotice("Recorded. This form was changed in another window, and that version is shown.");
      else if (result.cleared) setNotice("Recorded. The form is ready for the next one.");
    });
  }, [ready, confirmed, accessCurrent, save]);
  useEffect(() => {
    if (!ready || !rejected || !accessCurrent()) return;
    const id = rejected.operationKey, shown = () => !refused.current.includes(id) && Object.values(mine.current.entries).includes(id);
    if (!shown()) return;
    queueMicrotask(() => {
      if (!accessCurrent() || !shown()) return;
      refused.current = [...refused.current, id];
      if (save().state === "saved") setNotice(REFUSED);
    });
  }, [ready, rejected, accessCurrent, save]);
  // Reads the form when it opens, and again on coming back to this window, unless something here still has to be saved.
  // It comes after the recorded and refused entries, which compare with the form as this window last knew it.
  useEffect(() => {
    if (!accessCurrent()) return;
    let alive = true; queueMicrotask(() => { if (alive && accessCurrent() && !unsaved.current && !waiting.current) load(); });
    return () => { alive = false; };
  }, [load, accessCurrent]);

  /** Leaving now would lose something the person typed. */
  const dirty = typing && !isEmpty(draft);
  useEffect(() => { const guard = (event: Event) => { if (dirty) {
    event.preventDefault();
    setNotice(other ? "Choose which version of the form to keep before you leave." : "This device can’t save your form yet. Stay on this page until it can.");
  } }; window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard); }, [dirty, other]);
  useEffect(() => { if (!dirty) return; const guard = (event: BeforeUnloadEvent) => event.preventDefault(); window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard); }, [dirty]);
  useEffect(() => { const cancel = () => { repairController.current?.abort(); repairController.current = null; setRepairBusy(false); }; window.addEventListener("terroir:session-changed", cancel); return () => { cancel(); window.removeEventListener("terroir:session-changed", cancel); }; }, []);

  /** Answers the question about two versions. A choice counts only for the version that was shown: if storage changed since, it is asked again. */
  function choose(version: "mine" | "other") {
    if (!other || !accessCurrent()) return;
    let raw: string | null;
    try { raw = localStorage.getItem(key); } catch { setNotice(FULL); return; }
    if (raw === other.raw) { if (version === "other") mark(false); else { saved.current = other; asking.current = false; } }
    if (save().state !== "saved") return;
    setNotice(raw === null ? "The other window’s version is gone, so what’s in this window was kept. Nothing was sent."
      : raw !== other.raw ? "Both windows hold the same now. Nothing was sent." : version === "mine" ? "Kept what’s in this window. Nothing was sent." : "The other window’s version is shown. Nothing was sent.");
  }
  function recheck() {
    if (!accessCurrent()) return;
    if (unsaved.current ? save().state === "saved" : load()) setNotice("Checked again. Nothing was sent.");
  }
  async function repair() {
    if (!accessCurrent() || repairLocked || !unreadable || unreadableRaw.current === undefined || repairController.current) return;
    const controller = new AbortController(); repairController.current = controller; setRepairBusy(true);
    const typed = unsaved.current, recorded = mergeRecorded(mine.current.recorded, seen.current);
    const fresh: CollectionForm = typed ? withoutRecorded(mine.current, recorded, refused.current).form : { ...blankForm(), recorded };
    try {
      await preserveAndResetCollectionDraft(data, "form", unreadableRaw.current, JSON.stringify(fresh), localStorage, controller.signal);
      if (controller.signal.aborted || !accessCurrent()) return;
      mark(false); load();
      setNotice(`${typed ? "Kept what you typed here." : "Started a fresh form."} A copy of the unreadable one is kept on this device. Nothing was sent.`);
    } catch (error) { if (!controller.signal.aborted && accessCurrent()) setNotice(collectionDraftRepairFailure(error, "form")); }
    finally { if (repairController.current === controller) repairController.current = null; if (!controller.signal.aborted && accessCurrent()) setRepairBusy(false); }
  }
  return { draft, notice, setNotice, ready, blocked, dirty, unreadable, hasUnreadableRaw, other: other?.form ?? null, repairBusy, save, choose, recheck, repair };
}
