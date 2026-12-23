"use client";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { createWorkspaceAccess, WorkspaceAccessContext, useWorkspaceAccess } from "../service/workspace-access";
import styles from "../service/pilot-flow.module.css";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState, useMemo, useLayoutEffect, startTransition } from "react";
import { z } from "zod";
import { collectionScopeSchema } from "@/domains/pilot/collection/contract";
import { collectionStorageKey,readCollectionJournal } from "@/domains/pilot/collection/recovery";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { canonicalCollectionRequest,collectionRequestSchema, collectionWorkspaceSchema, type CollectionCommand, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { CollectionGate, type CollectionBlock } from "./collection-gate";
import { choiceNames, choiceTails, vintageWords } from "./choice-names";
import { CollectionForms, COLLECTION_INPUT } from "./collection-forms";
import { useCollectionOperation } from "./use-collection-operation";
const detailSchema = z.strictObject({ selected: collectionScopeSchema.shape.tenantId.nullable(), destination: z.string(), expectedVersion: z.number().int().nonnegative().nullable(), photoKind: z.enum(["exact_bottle", "label", "representative"]), photoRights: z.boolean(), photoTime: z.string() });
import { resolveCollectionPlaces, filterInventory, type InventorySort } from "./inventory-export";
import { InventoryExportControl } from "./inventory-export-control";
import { collectionDraftRepairFailure, preserveAndResetCollectionDraft } from "./draft-repair";
export function CollectionClient({ selector }: {
    selector: string;
}) {
    const [data, setData] = useState<{ identity: object; value: CollectionWorkspace } | null>(null);
    const [notice, setNotice] = useState("Loading your private collection…");
    const [block, setBlock] = useState<CollectionBlock | null>(null);
    const [request, setRequest] = useState({ revision: 0, session: 0, visibility: false });
    const identity = useMemo(() => ({ selector, session: request.session }), [selector, request.session]);
    const access = useMemo(() => createWorkspaceAccess(identity), [identity]);
    const [resolved, setResolved] = useState<{ identity: object; revision: number; current: boolean } | null>(null);
    const surface = useRef<HTMLDivElement>(null);
    const lastContext = useRef<Pick<CollectionWorkspace, "actorUserId" | "scope"> | null>(null);
    const [retained, setRetained] = useState(false);
    const refresh = useCallback(() => { access.invalidate(); setBlock(null); setRequest(value => ({ ...value, revision: value.revision + 1 })); }, [access]);
    useEffect(() => {
        const changed = (event: Event) => {
            access.invalidate();
            if (surface.current) { surface.current.hidden = true; surface.current.inert = true; surface.current.setAttribute("aria-hidden", "true"); }
            const visibility = isPilotVisibilityCheck(event);
            if (!visibility) {
                try { setRetained(Boolean(lastContext.current && readCollectionJournal(localStorage, lastContext.current)?.status !== "confirmed" && readCollectionJournal(localStorage, lastContext.current))); }
                catch { setRetained(true); }
                setData(null);
            }
            setNotice("Checking your access…"); setBlock(null);
            setRequest(value => ({ revision: value.revision + 1, session: value.session + (visibility ? 0 : 1), visibility }));
        };
        window.addEventListener("terroir:session-changed", changed);
        return () => window.removeEventListener("terroir:session-changed", changed);
    }, [access]);
    const previousAccess = useRef(access);
    useLayoutEffect(() => {
        if (previousAccess.current !== access) previousAccess.current.invalidate();
        previousAccess.current = access;
        // Route teardown revokes UI entry, but is not an authentication change.
        return () => access.grant(false);
    }, [access]);
    useEffect(() => {
        const abort = new AbortController(), generation = access.generation;
        const current = () => !abort.signal.aborted && access.generation === generation;
        void readFetch(`/api/pilot/collection${selector}`, { cache: "no-store", credentials: "same-origin", signal: abort.signal }).then(async response => {
            const body: unknown = await response.json(); if (!current()) return;
            const parsed = collectionWorkspaceSchema.safeParse(body);
            if (response.ok && parsed.success) {
                lastContext.current = parsed.data; setRetained(false); setData({ identity, value: parsed.data }); setNotice("");
                setResolved({ identity, revision: request.revision, current: true });
            } else {
                if (response.status === 401 || response.status === 403) setData(null);
                setResolved({ identity, revision: request.revision, current: false });
                setBlock(response.status === 401 ? "signed-out" : response.status === 403 ? "denied" : "unavailable"); setNotice("Your collection didn’t load. Nothing was changed.");
            }
        }).catch(() => { if (current()) { setResolved({ identity, revision: request.revision, current: false }); setBlock("unavailable"); setNotice("Your collection didn’t load. Nothing was changed."); } });
        return () => abort.abort();
    }, [selector, request.revision, identity, access]);
    const available = resolved?.identity === identity && resolved.revision === request.revision && resolved.current;
    const generation = access.generation;
    useLayoutEffect(() => { access.grant(available); }, [access, available, generation]);
    const lease = useMemo(() => ({ access, generation, allowed: available }), [access, generation, available]);
    const empty = !data || data.identity !== identity;
    useRetryOnReconnect(empty && block === "unavailable", refresh);
    if (empty)
        return <CollectionGate block={data ? null : block} retained={retained} refresh={refresh}/>;
    const hidden = request.visibility && !available;
    return <><section hidden={available}><p role="status">{notice || "Checking your access…"}</p>{resolved?.revision === request.revision && <PressButton onClick={refresh}>Try again</PressButton>}</section>
        <div ref={surface} hidden={hidden} inert={hidden} aria-hidden={hidden || undefined}>
            <WorkspaceAccessContext.Provider value={lease}><CollectionWorkspaceView key={`${data.value.actorUserId}:${data.value.scope.actorId}:${data.value.scope.tenantId}`} data={data.value} refresh={refresh} available={available}/></WorkspaceAccessContext.Provider>
        </div></>;
}

function CollectionWorkspaceView({ data, refresh, available }: {
    data: CollectionWorkspace;
    refresh: () => void;
    available: boolean;
}) {
    const accessCurrent = useWorkspaceAccess();
    const operation = useCollectionOperation(data, refresh);
    const [query, setQuery] = useState("");
    const [locationFilter, setLocationFilter] = useState("");
    const [statusFilter, setStatusFilter] = useState("");
    const [sort, setSort] = useState<InventorySort>("wine");
    const [selected, setSelected] = useState<string | null>(null);
    const [destination, setDestination] = useState("");
    const [photoKind, setPhotoKind] = useState<"exact_bottle" | "label" | "representative">("exact_bottle");
    const [photoRights, setPhotoRights] = useState(false);
    const [photoTime, setPhotoTime] = useState("");
    const [file, setFile] = useState<File | undefined>();
    const [retryFile,setRetryFile]=useState<File|undefined>();
    const [notice, setNotice] = useState("");
    const photoBusy = useRef(false);
    const [photoPreparing, setPhotoPreparing] = useState(false);
    useEffect(() => { if (accessCurrent()) { photoBusy.current = false; startTransition(() => setPhotoPreparing(false)); } }, [accessCurrent]);
    const [expectedVersion, setExpectedVersion] = useState<number | null>(null);
    const [detailReady, setDetailReady] = useState(false);
    const [detailBlocked, setDetailBlocked] = useState(false);
    const [detailUnreadable, setDetailUnreadable] = useState(false);
    const detailRaw = useRef<string | undefined>(undefined);
    const [hasDetailRaw, setHasDetailRaw] = useState(false);
    const operationStarted = useRef(false);
    // The last change this screen really sent. Another open tab shares the saved record, but not this.
    const sentKey = useRef<string | null>(null);
    const [operationInitiated, setOperationInitiated] = useState(false);
    const detailRepair = useRef<AbortController | null>(null);
    const [detailRepairBusy, setDetailRepairBusy] = useState(false);
    const detailKey = `${collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId)}:bottle-form`;
    const recheckBottleDetails = useCallback(() => {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(detailKey);
        const d = raw !== null ? detailSchema.parse(JSON.parse(raw)) : null;
        setSelected(d?.selected ?? null); setDestination(d?.destination ?? ""); setExpectedVersion(d?.expectedVersion ?? null);
        setPhotoKind(d?.photoKind ?? "exact_bottle"); setPhotoRights(d?.photoRights ?? false); setPhotoTime(d?.photoTime ?? "");
        setDetailReady(true); setDetailBlocked(false); setDetailUnreadable(false); detailRaw.current = undefined; setHasDetailRaw(false);
      } catch {
        detailRaw.current = raw ?? undefined; setHasDetailRaw(raw !== null); setDetailReady(false); setDetailBlocked(true); setDetailUnreadable(true);
        setNotice("The bottle details saved on this device can’t be read. Check again, or keep a copy and start fresh. Nothing was sent.");
      }
    }, [detailKey]);
    useEffect(() => { let alive = true; queueMicrotask(() => { if (alive) recheckBottleDetails(); }); return () => { alive = false; }; }, [recheckBottleDetails]);
    useEffect(() => { const cancel = () => { detailRepair.current?.abort(); detailRepair.current = null; setDetailRepairBusy(false); }; window.addEventListener("terroir:session-changed", cancel); return () => { cancel(); window.removeEventListener("terroir:session-changed", cancel); }; }, []);
    async function repairBottleDetails() {
      if (!accessCurrent() || operation.busy || operation.pending || detailRepair.current || photoBusy.current || !detailUnreadable || detailRaw.current === undefined) return;
      const controller = new AbortController(); detailRepair.current = controller; setDetailRepairBusy(true);
      try {
        const empty = detailSchema.parse({ selected: null, destination: "", expectedVersion: null, photoKind: "exact_bottle", photoRights: false, photoTime: "" });
        await preserveAndResetCollectionDraft(data, "bottle-form", detailRaw.current, JSON.stringify(empty), localStorage, controller.signal);
        if (controller.signal.aborted || !accessCurrent()) return;
        recheckBottleDetails(); setFile(undefined); setNotice("Started fresh. A copy of the unreadable details is kept on this device, and any change still waiting is untouched.");
      } catch (error) { if (!controller.signal.aborted && accessCurrent()) setNotice(collectionDraftRepairFailure(error, "bottle details")); }
      finally { if (detailRepair.current === controller) detailRepair.current = null; if (!controller.signal.aborted && accessCurrent()) setDetailRepairBusy(false); }
    }
    function details(patch: Partial<z.infer<typeof detailSchema>>) { if (!accessCurrent()) return; const d = { selected, destination, expectedVersion, photoKind, photoRights, photoTime, ...patch }; setSelected(d.selected); setDestination(d.destination); setExpectedVersion(d.expectedVersion); setPhotoKind(d.photoKind); setPhotoRights(d.photoRights); setPhotoTime(d.photoTime); try {
        const raw = JSON.stringify(detailSchema.parse(d));
        localStorage.setItem(detailKey, raw);
        if (localStorage.getItem(detailKey) !== raw)
            throw new Error();
        setDetailBlocked(false); setDetailUnreadable(false); setDetailReady(true);
    }
    catch {
        setDetailBlocked(true);
        setNotice("This device can’t save your changes, so nothing can be sent.");
    } }
    const locked = !available || operation.busy || operation.pending || operation.blocked || detailBlocked || !detailReady || photoPreparing || detailRepairBusy;
    const bottle = data.bottles.find(b => b.id === selected);
    const place = resolveCollectionPlaces(data);
    const locationName = (id: string) => place(id).label;
    const locationChoice = useMemo(() => { const resolve = resolveCollectionPlaces(data); return choiceNames(data.locations.map(l => ({ id: l.id, name: resolve(l.id).label }))); }, [data]);
    const locationWords = (id: string) => locationChoice(id) || locationName(id);
    const bottleTail = useMemo(() => choiceTails(data.bottles.map(b => ({ id: b.id, name: `${b.identity.producer_name} · ${b.identity.wine_name} · ${vintageWords(b.identity)}` }))), [data]);
    // Someone else changed the bottle after it was selected here. A move must start from what is true now.
    const bottleChanged = !!bottle && expectedVersion !== null && expectedVersion < bottle.stateVersion;
    const confirmedRequest = operation.journal?.status === "confirmed" ? operation.journal.request : null;
    // A move confirmed from this screen also changes the bottle. Follow it once, so the next move isn't called out of date.
    // A different destination here is a newer choice, perhaps from another tab: keep it and let the change be shown.
    // The saved details are shared between tabs, so leave them alone if another tab has replaced them.
    function followMove(movedVersion: number) {
        const next = { destination: "", expectedVersion: movedVersion };
        let mine = false;
        try {
            const raw = localStorage.getItem(detailKey);
            mine = raw === null || JSON.stringify(detailSchema.parse(JSON.parse(raw))) === JSON.stringify(detailSchema.parse({ selected, destination, expectedVersion, photoKind, photoRights, photoTime }));
        } catch { /* Unreadable details are not this screen's to replace. */ }
        if (mine) details(next);
        else { setDestination(next.destination); setExpectedVersion(next.expectedVersion); }
    }
    useEffect(() => {
        const confirmed = confirmedRequest?.command;
        if (confirmedRequest?.operationKey !== sentKey.current || confirmed?.kind !== "move" || !detailReady || detailBlocked || selected !== confirmed.bottleId || destination !== confirmed.locationId || expectedVersion !== confirmed.expectedVersion || !accessCurrent()) return;
        queueMicrotask(() => { if (accessCurrent()) followMove(confirmed.expectedVersion + 1); });
    });
    const visible = filterInventory(data, query, locationFilter, statusFilter, sort);
    useEffect(() => { const guard = (e: Event) => { if (operation.blocked && operationStarted.current || detailBlocked && !detailUnreadable || photoBusy.current) {
        e.preventDefault();
        setNotice("Keep this page open until your change is saved on this device.");
    } }; window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard); }, [operation.blocked, detailBlocked, detailUnreadable]);
    useEffect(() => { if (!operation.pending)
        return; const guard = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard); }, [operation.pending]);
    async function submit(command: CollectionCommand) { if (!accessCurrent() || locked)
        return; setNotice("");const request = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: crypto.randomUUID(), command }); operationStarted.current = true; setOperationInitiated(true); await operation.send(request, undefined, () => { sentKey.current = request.operationKey; }); }
    async function upload() { if (!accessCurrent() || !bottle || !file || locked || !photoRights || photoBusy.current)
        return; photoBusy.current = true;setNotice(""); setPhotoPreparing(true); try {
        if (file.size < 1 || file.size > 10485760 || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
            throw new Error();
        const bytes = await file.arrayBuffer(); if (!accessCurrent()) return;
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
        if (!accessCurrent()) return;
        const key = crypto.randomUUID();
        const request = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: key, command: { version: 1, kind: "photo", bottleId: bottle.id, objectPath: `${data.scope.tenantId}/${bottle.id}/${key}.${file.type === "image/jpeg" ? "jpg" : file.type.split("/")[1]}`, sha256: hash, mimeType: file.type, byteSize: file.size, capturedAt: new Date(photoTime).toISOString(), semantics: photoKind, rights: "owner-created" } });
        const form=new FormData();form.set("operation",JSON.stringify(request));form.set("photo",file);
        const validation=await fetch(`/api/pilot/collection/photo?tenantId=${data.scope.tenantId}`,{method:"POST",credentials:"same-origin",headers:{"X-Terroir-Photo-Mode":"validate"},body:form});
        const validated:unknown=await validation.json().catch(()=>null);if(!accessCurrent())return;if(!validation.ok||!validated||typeof validated!=="object"||!("validated" in validated)||validated.validated!==true||!("canonicalRequest" in validated)||validated.canonicalRequest!==canonicalCollectionRequest(request))throw new Error("photo_preflight_failed");
        operationStarted.current = true; setOperationInitiated(true); await operation.send(request, file);
    }
    catch {
        if (accessCurrent()) setNotice("The photo couldn’t be checked, so it wasn’t added. Use your own PNG, JPEG or WebP, up to 10 MB and 16 megapixels, with the date and time it was taken.");
    }
    finally {
        if (accessCurrent()) { photoBusy.current = false; setPhotoPreparing(false); }
    } }
    async function retry() {
        if (!accessCurrent() || !operation.journal) return;
        const r = operation.journal.request;
        setNotice("");
        try {
            if (retryFile && r.command.kind === "photo") {
                const bytes = await retryFile.arrayBuffer(); if (!accessCurrent()) return;
                const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
                if (!accessCurrent()) return;
                if (hash !== r.command.sha256 || retryFile.size !== r.command.byteSize || retryFile.type !== r.command.mimeType) {
                    setNotice("This image differs from the original. It was not sent.");
                    return;
                }
            }
            operationStarted.current = true; setOperationInitiated(true); await operation.send(r, retryFile, () => { sentKey.current = r.operationKey; });
        } catch {
            if (accessCurrent()) setNotice("The photo file can’t be read. Your change is kept; choose the same file again to retry.");
        }
    }
    function choose(id: string) { if (!accessCurrent()) return; if (locked) {
        setNotice("Finish the change that’s waiting before choosing another bottle.");
        return;
    } details({ selected: id, destination: "", expectedVersion: data.bottles.find(b => b.id === id)?.stateVersion ?? null, photoRights: false, photoTime: "" }); setFile(undefined);setNotice(""); }
    return <div className="grid gap-xl"><header className="grid gap-xs"><p className="text-caption uppercase tracking-wide text-ink-soft">Private collection · {data.tenantName}</p><h1 className="font-serif text-heading">Your collection</h1><p className="text-control text-ink-soft">{data.bottles.length} recorded {data.bottles.length === 1 ? "bottle" : "bottles"} · {data.locations.length} confirmed {data.locations.length === 1 ? "place" : "places"}</p></header><label className="grid gap-xs">Search wine, vintage, place or bottle ID<input className={COLLECTION_INPUT} type="search" value={query} onChange={e => setQuery(e.target.value)}/></label><div className="grid gap-md sm:grid-cols-3"><label className="grid gap-xs">Place<SelectField className={COLLECTION_INPUT} value={locationFilter} onChange={e => setLocationFilter(e.target.value)}><option value="">All places</option>{data.locations.map(l => <option key={l.id} value={l.id}>{locationChoice(l.id)}</option>)}</SelectField></label><label className="grid gap-xs">Bottle status<SelectField className={COLLECTION_INPUT} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="">All statuses</option><option value="sealed">Sealed</option><option value="open">Open</option><option value="closed">Closed</option></SelectField></label><label className="grid gap-xs">Sort bottles<SelectField className={COLLECTION_INPUT} value={sort} onChange={e => setSort(e.target.value as InventorySort)}><option value="wine">Wine A–Z</option><option value="location">Place A–Z</option><option value="vintage">Vintage newest first</option><option value="status">Status A–Z</option></SelectField></label></div><p className="text-control text-ink-soft">Choosing a cellar or room includes the places inside it. Places with the same name also show the end of their ID.</p><InventoryExportControl data={data}/><CollectionForms data={data} locked={locked} repairLocked={operation.busy || operation.pending || operation.blocked && operationInitiated || photoPreparing || detailRepairBusy} submit={submit} confirmed={operation.journal?.status==="confirmed"?operation.journal.request:null} pendingKey={operation.pending?operation.journal!.request.operationKey:null}/><p role="status" aria-atomic="true">{notice || operation.notice}</p>{operation.blocked && !operationInitiated && <PressButton onClick={refresh}>Check again</PressButton>}{detailUnreadable && <section className="grid gap-sm rounded-card border border-edge p-md" aria-label="Saved bottle details"><PressButton disabled={detailRepairBusy} onClick={() => { if (accessCurrent()) recheckBottleDetails(); }}>Check again</PressButton><PressButton disabled={operation.busy || operation.pending || photoPreparing || detailRepairBusy || !hasDetailRaw} busy={detailRepairBusy} onClick={() => void repairBottleDetails()}>Keep a copy and start fresh</PressButton><p className="text-control text-ink-soft">A copy is kept on this device first. Only the bottle details form starts over; recorded changes stay as they are.</p></section>}{detailBlocked && !detailUnreadable && <PressButton disabled={operation.busy || photoPreparing} onClick={() => details({})}>Try saving again</PressButton>}{locked&&<p className="text-control text-ink-soft">You can choose a bottle again once the last change is confirmed.</p>}{operation.pending && <section className="grid gap-sm rounded-card border border-edge bg-surface-raised p-md"><h2 className="font-serif text-subheading">Change not confirmed yet</h2><p className="break-all text-control">{operation.journal?.request.command.kind} · {operation.journal?.request.operationKey}</p><p className="text-control">Sending again uses exactly what you entered, so it can’t be recorded twice. If a photo hadn’t finished uploading, choose the same file again.</p>{operation.journal?.request.command.kind === "photo" && <label>Original image for retry<input type="file" accept="image/png,image/jpeg,image/webp" className={COLLECTION_INPUT} disabled={!available} onChange={e => { if (accessCurrent()) setRetryFile(e.target.files?.[0]); }}/></label>}<PressButton busy={operation.busy} disabled={operation.blocked} onClick={() => void retry()}>Check and send again</PressButton>{operation.journal?.status === "rejected" && <PressButton onClick={operation.discardRejected}>Got it, reload my collection</PressButton>}</section>}
 <section aria-labelledby="bottles-heading" className="grid gap-md"><h2 id="bottles-heading" className="font-serif text-subheading">Bottles</h2><p role="status" aria-atomic="true" className="text-control text-ink-soft">Showing {visible.length} of {data.bottles.length} {data.bottles.length === 1 ? "bottle" : "bottles"}</p><div className="grid gap-lg sm:grid-cols-2 lg:grid-cols-3">{visible.map(b=>{const priority={exact_bottle:0,label:1,representative:2};const photo=data.photos.filter(p=>p.bottleId===b.id).sort((a,c)=>priority[a.semantics]-priority[c.semantics]||c.recordedAt.localeCompare(a.recordedAt)||c.id.localeCompare(a.id))[0];return <article key={b.id} className="overflow-hidden rounded-card border border-edge bg-surface-raised"><CollectionPhoto key={photo?.id??b.id} photo={photo} bottle={b} tenantId={data.scope.tenantId}/><div className="grid gap-sm p-md"><h3 className="font-serif text-subheading">{b.identity.wine_name}</h3><p>{b.identity.producer_name} · {vintageWords(b.identity)}</p><p className="text-control">{b.identity.volume_ml} ml · {b.status}</p><p className={styles.location}>{locationWords(b.locationId)}</p><details className="text-caption text-ink-soft"><summary className="min-h-11 flex items-center gap-xs focus-ring">Full bottle ID{bottleTail(b.id)&&<span className={styles.mono}>{bottleTail(b.id)}</span>}</summary><p className={`${styles.mono} break-all`}>{b.id}</p></details><PressButton disabled={locked} onClick={()=>choose(b.id)}>Select this bottle</PressButton></div></article>;})}</div>{visible.length===0&&<p>No recorded bottles match. Add reviewed bottles or change your search.</p>}</section>
 <section className="grid gap-sm" aria-labelledby="cellar-heading"><h2 id="cellar-heading" className="font-serif text-subheading">Your cellar places</h2><p className="text-control text-ink-soft">Confirmed places and the bottles recorded in each. Select a bottle to move it.</p><ul className="grid gap-sm sm:grid-cols-2">{data.locations.map(l => <li key={l.id} className="rounded-card border border-edge p-md"><h3 className={styles.location}>{l.name}</h3><p className="text-control">{l.kind.replaceAll("_", " ")}{l.parentId ? ` · within ${locationName(l.parentId)}` : ""} · {data.bottles.filter(b => b.locationId === l.id).length} {data.bottles.filter(b => b.locationId === l.id).length === 1 ? "bottle" : "bottles"}</p><ul>{data.bottles.filter(b => b.locationId === l.id).map(b => <li key={b.id}><button className="min-h-11 text-left focus-ring" disabled={locked} onClick={() => choose(b.id)}>{b.identity.producer_name} · {b.identity.wine_name} · {vintageWords(b.identity)}{bottleTail(b.id) && <> · <span className={styles.mono}>{bottleTail(b.id)}</span></>}</button><details className="text-caption text-ink-soft"><summary className="min-h-11 flex items-center gap-xs focus-ring">Full bottle ID</summary><p className={`${styles.mono} break-all`}>{b.id}</p></details></li>)}</ul></li>)}</ul></section>
 {bottle && <ActionIsland label={`Bottle details · ${bottle.identity.wine_name}`} title="Move or photograph this bottle" dirty={operation.pending} blockedMessage="Confirm the last change before closing this."><div className="grid gap-md"><details className="text-control"><summary>Full bottle ID{bottleTail(bottle.id) && <> <span className={styles.mono}>{bottleTail(bottle.id)}</span></>}</summary><p className={`${styles.mono} break-all`}>{bottle.id}</p></details><p className="text-control">Now in {locationWords(bottle.locationId)}</p>{bottleChanged && <div className="grid justify-items-start gap-sm rounded-card border border-edge p-md"><p id="bottle-changed" className="text-control text-risk-ink">This bottle changed. Check where it is now, then try again.</p><PressButton disabled={locked} onClick={() => details({ destination: "", expectedVersion: bottle.stateVersion })}>I’ve checked where it is</PressButton></div>}<label>Move this sealed bottle to<SelectField className={COLLECTION_INPUT} value={destination} disabled={locked || bottleChanged || bottle.status !== "sealed"} aria-describedby={bottleChanged ? "bottle-changed" : undefined} onChange={e => details({ destination: e.target.value })}><option value="">Choose a place</option>{data.locations.filter(l => l.id !== bottle.locationId).map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{locationChoice(l.id)}</option>)}</SelectField></label>{bottle.status!=="sealed"&&<p>Only sealed bottles can be moved.</p>}<PressButton disabled={locked || bottleChanged || !destination || bottle.status !== "sealed"} onClick={() => void submit({ version: 1, kind: "move", bottleId: bottle.id, locationId: destination, expectedVersion: expectedVersion ?? bottle.stateVersion })}>Record the move</PressButton><label>Your image<input type="file" accept="image/png,image/jpeg,image/webp" disabled={locked} className={COLLECTION_INPUT} onChange={e => { if (accessCurrent()) setFile(e.target.files?.[0]); }}/></label><label>What the photo shows<SelectField className={COLLECTION_INPUT} value={photoKind} disabled={locked} onChange={e => details({ photoKind: e.target.value as typeof photoKind })}><option value="exact_bottle">This exact bottle</option><option value="label">Its label</option><option value="representative">Representative image</option></SelectField></label><label>When the photo was taken<input type="datetime-local" className={COLLECTION_INPUT} value={photoTime} disabled={locked} onChange={e => details({ photoTime: e.target.value })}/></label><label className="flex min-h-11 gap-sm"><input type="checkbox" checked={photoRights} disabled={locked} onChange={e => details({ photoRights: e.target.checked })}/>I created this still image (up to 10 MB and 16 megapixels) and consent to its private storage.</label><PressButton disabled={locked || !file || !photoRights || !photoTime} onClick={() => void upload()}>Save photo</PressButton><p className="text-control text-ink-soft">Market price, comparisons and rarity are unavailable until a dated, attributable source is attached.</p></div></ActionIsland>}
 </div>;
}

function CollectionPhoto({photo,bottle,tenantId}:{photo:CollectionWorkspace["photos"][number]|undefined;bottle:CollectionWorkspace["bottles"][number];tenantId:string}){
 const [failed,setFailed]=useState(false);
 return <figure>{photo&&!failed?<div className="aspect-[4/3] flex items-center justify-center bg-surface"><Image unoptimized width={800} height={600} className="h-full w-full object-contain" src={`/api/pilot/collection/photo?tenantId=${tenantId}&photoId=${photo.id}`} alt={`${photo.semantics==="exact_bottle"?"Photograph of this bottle":photo.semantics==="label"?"Label photograph":"Representative owner photograph"}: ${bottle.identity.producer_name} ${bottle.identity.wine_name}`} referrerPolicy="no-referrer" onError={()=>setFailed(true)}/></div>:null}<figcaption className={`${styles.photoCaption} px-md py-xs text-caption text-ink-soft`}>{photo&&!failed ? <>{photo.semantics==="representative"?"Representative image, not this exact bottle":photo.semantics==="label"?"Label photograph":"Exact bottle photograph"} · captured {new Date(photo.capturedAt).toLocaleDateString()}</> : <span>{failed?"Photograph unavailable":"No owner photograph yet"}</span>}</figcaption></figure>;
}
