"use client";
import { useEffect, useRef, useState, useMemo, useLayoutEffect, startTransition, useContext } from "react";
import { useWorkspaceAccess, WorkspaceAccessContext } from "../service/workspace-access";
import { collectionRequestSchema, matchesCollectionResponse, type CollectionRequest, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { readCollectionJournal, beginCollectionOperation, advanceCollectionOutcome, clearCollectionRejected, sameJournal, settledCollectionOperation, type CollectionJournal } from "@/domains/pilot/collection/recovery";
const REFUSED = "This change was refused. Reload your collection before trying again.";
const WAITING = "A change from another window is still waiting. Nothing was sent from here.";
const BEHIND = "Another window made a change first. Nothing was sent from here. Check your entry, then try again.";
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
    function showOutcome(value:CollectionJournal){setJournal(value);setNotice(value.status==="confirmed"?"Recorded in your collection.":value.status==="rejected"?REFUSED:"We couldn’t confirm this was recorded. Check and send again: it won’t be recorded twice.");if(value.status==="confirmed")refresh();}
    useEffect(() => { if (!accessCurrent()) return; alive.current = true; try {
        const recovered = readCollectionJournal(localStorage, identity);
        queueMicrotask(() => { if (alive.current && accessCurrent() && activeIdentity.current === identity) {
            setJournal(recovered);
            setBlocked(false);
            // The change this window was waiting for has its answer.
            if (!recovered || recovered.status === "confirmed" || recovered.status === "rejected") setNotice(shown => shown !== WAITING ? shown : recovered?.status === "rejected" ? REFUSED : "");
        } });
    }
    catch {
        queueMicrotask(() => { if (alive.current && accessCurrent() && activeIdentity.current === identity) {
            setBlocked(true);
            setNotice("This device can’t save changes, so nothing can be sent.");
        } });
    } return () => { alive.current = false; }; }, [identity, accessCurrent]);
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
            // Another tab may have the answer to this same request already: show it instead of sending.
            const settled = settledCollectionOperation(localStorage, parsed);
            if (settled) { busyRef.current = false; setBusy(false); showOutcome(settled); return; }
            // Another window changed the saved record since this one read it. With nothing of its own waiting, this one only has to catch up.
            const stored = readCollectionJournal(localStorage, parsed);
            if ((!journal || journal.status === "confirmed") && !sameJournal(stored, journal)) {
                busyRef.current = false; setBusy(false); setJournal(stored); refresh();
                setNotice(!stored || stored.status === "confirmed" ? BEHIND : stored.status === "rejected" ? REFUSED : WAITING);
                return;
            }
            frozen = beginCollectionOperation(localStorage, parsed, journal);
            setJournal(frozen);
        }
        catch {
            if (!current()) return;
            busyRef.current = false;
            setBusy(false);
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
    catch {
        try{setJournal(readCollectionJournal(localStorage,data));}catch{}
        setBlocked(true);
    } }
    return { journal, busy, blocked, notice, pending: !!journal && journal.status !== "confirmed", send, discardRejected };
}
