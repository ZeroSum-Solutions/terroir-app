"use client";
import { useEffect, useRef, useState, useMemo, useCallback, useLayoutEffect, startTransition, useContext } from "react";
import { useWorkspaceAccess, WorkspaceAccessContext } from "../service/workspace-access";
import { collectionRequestSchema, matchesCollectionResponse, type CollectionRequest, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { readCollectionJournal, beginCollectionOperation, advanceCollectionOutcome, clearCollectionRejected, type CollectionJournal } from "@/domains/pilot/collection/recovery";
export function useCollectionOperation(data: CollectionWorkspace, refresh: () => void) {
    const accessCurrent = useWorkspaceAccess();
    const lease = useContext(WorkspaceAccessContext);
    const { actorUserId, scope: { actorId, tenantId } } = data;
    const identity = useMemo(() => ({ actorUserId, scope: { actorId, tenantId } }), [actorUserId, actorId, tenantId]);
    const activeIdentity = useRef(identity);
    useLayoutEffect(() => { activeIdentity.current = identity; }, [identity]);
    const [journal, setJournal] = useState<CollectionJournal | null>(null);
    const [busy, setBusy] = useState(false);
    const [blocked, setBlocked] = useState(true);
    const [notice, setNotice] = useState("");
    const busyRef = useRef(false);
    const alive = useRef(true);
    const current = () => alive.current && accessCurrent() && activeIdentity.current === identity;
    function showOutcome(value:CollectionJournal){setJournal(value);setNotice(value.status==="confirmed"?"Recorded in your collection.":value.status==="rejected"?"This change was refused. Reload your collection before trying again.":"We couldn’t confirm this was recorded. Check and send again: it won’t be recorded twice.");if(value.status==="confirmed")refresh();}
    useEffect(() => { if (!accessCurrent()) return; alive.current = true; try {
        const recovered = readCollectionJournal(localStorage, identity);
        queueMicrotask(() => { if (alive.current && accessCurrent() && activeIdentity.current === identity) {
            setJournal(recovered);
            setBlocked(false);
        } });
    }
    catch {
        queueMicrotask(() => { if (alive.current && accessCurrent() && activeIdentity.current === identity) {
            setBlocked(true);
            setNotice("This device can’t save changes, so nothing can be sent.");
        } });
    } return () => { alive.current = false; }; }, [identity, accessCurrent]);
    /** Another window moved the saved operation on: show what it saved and let the person look. Only an unreadable save locks. */
    function showOtherWindow() {
        try { const saved = readCollectionJournal(localStorage, data); setJournal(saved); setNotice("Another window changed this. What is saved is shown now; check it, then go on. Nothing was sent."); if (saved?.status === "confirmed") refresh(); return true; }
        catch { setBlocked(true); return false; }
    }
    const held = useRef<string | undefined>(undefined);
    useEffect(() => { held.current = journal?.status === "confirmed" ? journal.request.operationKey : undefined; }, [journal]);
    /** The saved form moved on in another window, so read its saved operation too: both then show the same moment. */
    const reread = useCallback(() => {
        if (!alive.current || !accessCurrent() || activeIdentity.current !== identity || busyRef.current) return;
        try {
            const saved = readCollectionJournal(localStorage, identity);
            setJournal(saved);
            // What the other window recorded is not in the list shown here yet.
            if (saved?.status === "confirmed" && saved.request.operationKey !== held.current) refresh();
        } catch { setBlocked(true); }
    }, [accessCurrent, identity, refresh]);
    /** Calls `onDispatch` only when the request really leaves this screen, just before it does. */
    async function send(request: CollectionRequest, file?: File, onDispatch?: () => void) {
        if (!current() || busyRef.current || blocked)
            return;
        busyRef.current = true;
        setBusy(true);
        let frozen: CollectionJournal;
        try {
            const parsed = collectionRequestSchema.parse(request);
            if (parsed.actorUserId !== actorUserId || parsed.scope.actorId !== actorId || parsed.scope.tenantId !== tenantId) throw new Error("collection_scope_changed");
            frozen = beginCollectionOperation(localStorage, parsed, journal);
            if(frozen.status==="confirmed"||frozen.status==="rejected"){showOutcome(frozen);busyRef.current=false;setBusy(false);return;}
            setJournal(frozen);
        }
        catch (error) {
            if (!current()) return;
            busyRef.current = false;
            setBusy(false);
            const moved = error instanceof Error && (error.message === "collection_journal_changed" || error.message === "unresolved_collection_operation");
            if (moved && showOtherWindow()) return;
            setBlocked(true);
            try{setJournal(readCollectionJournal(localStorage,data));}catch{}
            setNotice("This device couldn’t save the change, so nothing was sent.");
            return;
        }
        // A dispatched exact journal may settle after an ordinary route teardown.
        // Authentication/visibility changes still revoke it, including after unmount.
        let revoked = false;
        const revoke = () => { revoked = true; window.removeEventListener("terroir:session-changed", revoke); };
        window.addEventListener("terroir:session-changed", revoke);
        const settlementCurrent = () => !revoked && activeIdentity.current === identity
            && (!lease || lease.allowed && lease.access.generation === lease.generation);
        const controller = new AbortController();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            let body: BodyInit = JSON.stringify(frozen.request);
            let headers: HeadersInit = { "Content-Type": "application/json" };
            if (file && request.command.kind === "photo") {
                const form = new FormData();
                form.set("operation", body);
                form.set("photo", file);
                body = form;
                headers = {};
            }
            if (!current()) return;
            onDispatch?.();
            const { response, result } = await Promise.race([
                (async () => {
                    const response = await fetch(`/api/pilot/collection${request.command.kind === "photo" ? "/photo" : ""}?tenantId=${request.scope.tenantId}`, { method: "POST", credentials: "same-origin", headers, body, signal: controller.signal });
                    const result: unknown = await response.json().catch(() => null);
                    return { response, result };
                })(),
                new Promise<{ response: Response; result: unknown }>((_resolve, reject) => { timeout = setTimeout(() => { controller.abort(); reject(new Error("collection_timeout")); }, 60_000); }),
            ]);
            if (!settlementCurrent()) return;
            if (response.ok && result && typeof result === "object" && "receipt" in result && matchesCollectionResponse(request,result)) {
                const confirmed = advanceCollectionOutcome(localStorage, frozen.request, { status: "confirmed", receipt: result.receipt });
                if (alive.current) {
                    showOutcome(confirmed);
                }
            }
            else {
                const rejected = response.status === 409 && result && typeof result === "object" && "code" in result && result.code === "operation_rejected";
                const retained = advanceCollectionOutcome(localStorage, frozen.request, { status: rejected ? "rejected" : "uncertain" });
                if (alive.current) {
                    showOutcome(retained);
                }
            }
        }
        catch {
            if (!settlementCurrent()) return;
            try {
                const retained = advanceCollectionOutcome(localStorage, frozen.request, { status: "uncertain" });
                if (alive.current)showOutcome(retained);
            }
            catch {
                if (alive.current){try{setJournal(readCollectionJournal(localStorage,data));}catch{}
                    setBlocked(true);
                    setNotice("This change doesn’t match what’s saved on this device. Reload the page before going on.");
                }
            }
        }
        finally {
            if (timeout !== undefined) clearTimeout(timeout);
            window.removeEventListener("terroir:session-changed", revoke);
            if (current()) { busyRef.current = false; if (alive.current) setBusy(false); }
        }
    }
    useEffect(() => { if (accessCurrent()) { busyRef.current = false; startTransition(() => setBusy(false)); } }, [accessCurrent]);
    function discardRejected() { if (!current() || busyRef.current || journal?.status !== "rejected")
        return; try {
        clearCollectionRejected(localStorage,journal);
        setJournal(null);
        refresh();
    }
    catch (error) {
        if (error instanceof Error && error.message === "collection_journal_changed") { showOtherWindow(); return; }
        setBlocked(true); setNotice("This device can’t save changes, so nothing can be sent.");
    } }
    return { journal, busy, blocked, notice, pending: !!journal && journal.status !== "confirmed", send, discardRejected, reread };
}
