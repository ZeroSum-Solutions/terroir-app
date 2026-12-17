"use client";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { createWorkspaceAccess, WorkspaceAccessContext, useWorkspaceAccess } from "../service/workspace-access";
import styles from "../service/pilot-flow.module.css";
import { Tonight } from "./tonight";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import Link from "next/link";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState, useMemo, useLayoutEffect, startTransition } from "react";
import { z } from "zod";
import { collectionScopeSchema } from "@/domains/pilot/collection/contract";
import { collectionStorageKey,readCollectionJournal } from "@/domains/pilot/collection/recovery";
import { PressButton } from "@/components/terroir-ui/press-button";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { canonicalCollectionRequest,collectionRequestSchema, collectionWorkspaceSchema, type CollectionCommand, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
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
    const [request, setRequest] = useState({ revision: 0, session: 0, visibility: false });
    const identity = useMemo(() => ({ selector, session: request.session }), [selector, request.session]);
    const access = useMemo(() => createWorkspaceAccess(identity), [identity]);
    const [resolved, setResolved] = useState<{ identity: object; revision: number; current: boolean } | null>(null);
    const surface = useRef<HTMLDivElement>(null);
    const lastContext = useRef<Pick<CollectionWorkspace, "actorUserId" | "scope"> | null>(null);
    const [retained, setRetained] = useState(false);
    const refresh = useCallback(() => { access.invalidate(); setRequest(value => ({ ...value, revision: value.revision + 1 })); }, [access]);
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
            setNotice("Rechecking collection access…");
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
        void fetch(`/api/pilot/collection${selector}`, { cache: "no-store", credentials: "same-origin", signal: abort.signal }).then(async response => {
            const body: unknown = await response.json(); if (!current()) return;
            const parsed = collectionWorkspaceSchema.safeParse(body);
            if (response.ok && parsed.success) {
                lastContext.current = parsed.data; setRetained(false); setData({ identity, value: parsed.data }); setNotice("");
                setResolved({ identity, revision: request.revision, current: true });
            } else {
                if (response.status === 401 || response.status === 403) setData(null);
                setResolved({ identity, revision: request.revision, current: false });
                setNotice(response.status === 401 ? "Sign in to open your collection." : response.status === 403 ? "This collection is not assigned to your account." : "Collection data is temporarily unavailable.");
            }
        }).catch(() => { if (current()) { setResolved({ identity, revision: request.revision, current: false }); setNotice("Collection data is temporarily unavailable."); } });
        return () => abort.abort();
    }, [selector, request.revision, identity, access]);
    const available = resolved?.identity === identity && resolved.revision === request.revision && resolved.current;
    const generation = access.generation;
    useLayoutEffect(() => { access.grant(available); }, [access, available, generation]);
    const lease = useMemo(() => ({ access, generation, allowed: available }), [access, generation, available]);
    if (!data || data.identity !== identity)
        return <section className="grid gap-md"><p role="status" aria-atomic="true">{data ? "Loading your private collection…" : notice}</p>{retained && <p>An unconfirmed change from your previous session is kept on this device. Sign back in to the same account to confirm it.</p>}<div className="flex flex-wrap gap-sm"><PressButton onClick={refresh}>Retry collection</PressButton><Link className="min-h-11 rounded-pill px-md py-sm focus-ring" href="/pilot">Sign in</Link></div></section>;
    const hidden = request.visibility && !available;
    return <><section hidden={available}><p role="status">{notice || "Rechecking collection access…"}</p>{resolved?.revision === request.revision && <PressButton onClick={refresh}>Retry collection</PressButton>}</section>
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
        setNotice("The saved bottle details could not be read. Recheck storage or preserve them before starting fresh. You can leave this workspace; nothing was submitted.");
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
        recheckBottleDetails(); setFile(undefined); setNotice("Started fresh bottle details. The exact unreadable original remains preserved in this account's scoped storage. Retained operations stay unchanged.");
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
        setNotice("Your edited bottle details cannot be retained. No operation can submit.");
    } }
    const locked = !available || operation.busy || operation.pending || operation.blocked || detailBlocked || !detailReady || photoPreparing || detailRepairBusy;
    const bottle = data.bottles.find(b => b.id === selected);
    const place = resolveCollectionPlaces(data);
    const locationName = (id: string) => place(id).label;
    const visible = filterInventory(data, query, locationFilter, statusFilter, sort);
    useEffect(() => { const guard = (e: Event) => { if (operation.blocked && operationStarted.current || detailBlocked && !detailUnreadable || photoBusy.current) {
        e.preventDefault();
        setNotice("Keep this workspace open until its recovery state is retained.");
    } }; window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard); }, [operation.blocked, detailBlocked, detailUnreadable]);
    useEffect(() => { if (!operation.pending)
        return; const guard = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard); }, [operation.pending]);
    async function submit(command: CollectionCommand) { if (!accessCurrent() || locked)
        return; setNotice("");const request = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: crypto.randomUUID(), command }); operationStarted.current = true; setOperationInitiated(true); await operation.send(request); }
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
        if (accessCurrent()) setNotice("Image validation did not finish. Use your own still PNG/JPEG/WebP up to 10 MB and 16 megapixels, with its actual capture date/time. No photo operation was submitted to the ledger.");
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
            operationStarted.current = true; setOperationInitiated(true); await operation.send(r, retryFile);
        } catch {
            if (accessCurrent()) setNotice("The original image could not be read. Your operation remains retained; reselect the original file to retry.");
        }
    }
    function choose(id: string) { if (!accessCurrent()) return; if (locked) {
        setNotice("Resolve the retained operation before selecting another bottle.");
        return;
    } details({ selected: id, destination: "", expectedVersion: data.bottles.find(b => b.id === id)?.stateVersion ?? null, photoRights: false, photoTime: "" }); setFile(undefined);setNotice(""); }
    return <div className="grid gap-xl"><header className="grid gap-xs"><p className="text-caption uppercase tracking-wide text-ink-soft">Private collection · {data.tenantName}</p><h1 className="font-serif text-heading">Your collection</h1><p className="text-control text-ink-soft">{data.bottles.length} recorded {data.bottles.length === 1 ? "bottle" : "bottles"} · {data.locations.length} confirmed {data.locations.length === 1 ? "place" : "places"}</p></header><label className="grid gap-xs">Search wine, vintage, place or bottle ID<input className={COLLECTION_INPUT} type="search" value={query} onChange={e => setQuery(e.target.value)}/></label><div className="grid gap-md sm:grid-cols-3"><label className="grid gap-xs">Place<select className={COLLECTION_INPUT} value={locationFilter} onChange={e => setLocationFilter(e.target.value)}><option value="">All places</option>{data.locations.map(l => <option key={l.id} value={l.id}>{locationName(l.id)} · …{l.id.slice(-8)}</option>)}</select></label><label className="grid gap-xs">Bottle status<select className={COLLECTION_INPUT} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="">All statuses</option><option value="sealed">Sealed</option><option value="open">Open</option><option value="closed">Closed</option></select></label><label className="grid gap-xs">Sort bottles<select className={COLLECTION_INPUT} value={sort} onChange={e => setSort(e.target.value as InventorySort)}><option value="wine">Wine A–Z</option><option value="location">Place A–Z</option><option value="vintage">Vintage newest first</option><option value="status">Status A–Z</option></select></label></div><p className="text-control text-ink-soft">Selecting a cellar or room includes its confirmed places inside. Place IDs distinguish matching names.</p><InventoryExportControl data={data}/><CollectionForms data={data} locked={locked} repairLocked={operation.busy || operation.pending || operation.blocked && operationInitiated || photoPreparing || detailRepairBusy} submit={submit} confirmed={operation.journal?.status==="confirmed"?operation.journal.request:null}/><p role="status" aria-atomic="true">{notice || operation.notice}</p>{operation.blocked && !operationInitiated && <PressButton onClick={refresh}>Recheck collection access and recovery storage</PressButton>}{detailUnreadable && <section className="grid gap-sm rounded-card border border-edge p-md" aria-label="Bottle detail recovery"><PressButton disabled={detailRepairBusy} onClick={() => { if (accessCurrent()) recheckBottleDetails(); }}>Recheck saved bottle details</PressButton><PressButton disabled={operation.busy || operation.pending || photoPreparing || detailRepairBusy || !hasDetailRaw} busy={detailRepairBusy} onClick={() => void repairBottleDetails()}>Preserve unreadable bottle details and start fresh</PressButton><p className="text-control text-ink-soft">The original bytes stay preserved in this account’s storage before only its bottle-details form is reset. Retained ledger operations stay unchanged.</p></section>}{detailBlocked && !detailUnreadable && <PressButton disabled={operation.busy || photoPreparing} onClick={() => details({})}>Retry retaining bottle details</PressButton>}{locked&&<p className="text-control text-ink-soft">Selection paused while recovery storage or the current operation needs confirmation.</p>}{operation.pending && <section className="grid gap-sm rounded-card border border-edge bg-surface-raised p-md"><h2 className="font-serif text-subheading">Original operation retained</h2><p className="break-all text-control">{operation.journal?.request.command.kind} · {operation.journal?.request.operationKey}</p><p className="text-control">Retry sends the same identity and details. For an unuploaded image, reselect the original file. Its exact bytes must match.</p>{operation.journal?.request.command.kind === "photo" && <label>Original image for retry<input type="file" accept="image/png,image/jpeg,image/webp" className={COLLECTION_INPUT} disabled={!available} onChange={e => { if (accessCurrent()) setRetryFile(e.target.files?.[0]); }}/></label>}<PressButton busy={operation.busy} disabled={operation.blocked} onClick={() => void retry()}>Retry original operation</PressButton>{operation.journal?.status === "rejected" && <PressButton onClick={operation.discardRejected}>Acknowledge rejection and reload stock</PressButton>}</section>}
 <Tonight data={data} locked={locked} choose={choose}/>
 <section aria-labelledby="bottles-heading" className="grid gap-md"><h2 id="bottles-heading" className="font-serif text-subheading">Bottles</h2><p role="status" aria-atomic="true" className="text-control text-ink-soft">Showing {visible.length} of {data.bottles.length} {data.bottles.length === 1 ? "bottle" : "bottles"}</p><div className="grid gap-lg sm:grid-cols-2 lg:grid-cols-3">{visible.map(b=>{const priority={exact_bottle:0,label:1,representative:2};const photo=data.photos.filter(p=>p.bottleId===b.id).sort((a,c)=>priority[a.semantics]-priority[c.semantics]||c.recordedAt.localeCompare(a.recordedAt)||c.id.localeCompare(a.id))[0];return <article key={b.id} className="overflow-hidden rounded-card border border-edge bg-surface-raised"><CollectionPhoto key={photo?.id??b.id} photo={photo} bottle={b} tenantId={data.scope.tenantId}/><div className="grid gap-sm p-md"><h3 className="font-serif text-subheading">{b.identity.wine_name}</h3><p>{b.identity.producer_name} · {b.identity.vintage_year??(b.identity.vintage_kind==="non_vintage"?"NV":"Vintage unknown")}</p><p className="text-control">{b.identity.volume_ml} ml · {b.status}</p><p className={styles.location}>{locationName(b.locationId)}</p><details className="text-caption text-ink-soft"><summary className="min-h-11 flex items-center gap-xs focus-ring">Exact bottle <span className={styles.mono}>…{b.id.slice(-8)}</span></summary><p className={`${styles.mono} break-all`}>{b.id}</p></details><PressButton disabled={locked} onClick={()=>choose(b.id)}>Select this bottle</PressButton></div></article>;})}</div>{visible.length===0&&<p>No recorded bottles match. Add reviewed bottles or change your search.</p>}</section>
 <section className="grid gap-sm" aria-labelledby="cellar-heading"><h2 id="cellar-heading" className="font-serif text-subheading">Your cellar places</h2><p className="text-control text-ink-soft">Confirmed places and the bottles recorded in each. Select a bottle to move it.</p><ul className="grid gap-sm sm:grid-cols-2">{data.locations.map(l => <li key={l.id} className="rounded-card border border-edge p-md"><h3 className={styles.location}>{l.name}</h3><p className="text-control">{l.kind.replaceAll("_", " ")}{l.parentId ? ` · within ${locationName(l.parentId)}` : ""} · {data.bottles.filter(b => b.locationId === l.id).length} {data.bottles.filter(b => b.locationId === l.id).length === 1 ? "bottle" : "bottles"}</p><ul>{data.bottles.filter(b => b.locationId === l.id).map(b => <li key={b.id}><button className="min-h-11 text-left focus-ring" disabled={locked} onClick={() => choose(b.id)}>{b.identity.producer_name} · {b.identity.wine_name} · <span className={styles.mono} aria-hidden="true">…{b.id.slice(-8)}</span></button><details className="text-caption text-ink-soft"><summary className="min-h-11 flex items-center gap-xs focus-ring">Full bottle ID</summary><p className={`${styles.mono} break-all`}>{b.id}</p></details></li>)}</ul></li>)}</ul></section>
 {bottle && <ActionIsland label={`Bottle details · ${bottle.identity.wine_name}`} title="Confirmed placement and photograph" dirty={operation.pending} blockedMessage="Keep the original operation until its receipt is confirmed."><div className="grid gap-md"><details className="text-control"><summary>Bottle <span className={styles.mono}>…{bottle.id.slice(-8)}</span></summary><p className={`${styles.mono} break-all`}>{bottle.id}</p></details><p className="text-control">Currently {locationName(bottle.locationId)} · current version {bottle.stateVersion} · reviewed version {expectedVersion ?? bottle.stateVersion}</p><label>Move this sealed bottle to<select className={COLLECTION_INPUT} value={destination} disabled={locked || bottle.status !== "sealed"} onChange={e => details({ destination: e.target.value })}><option value="">Choose confirmed destination</option>{data.locations.filter(l => l.id !== bottle.locationId).map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{locationName(l.id)} · …{l.id.slice(-8)}</option>)}</select></label>{bottle.status!=="sealed"&&<p>Only sealed bottles can be moved.</p>}<PressButton disabled={locked || !destination || bottle.status !== "sealed"} onClick={() => void submit({ version: 1, kind: "move", bottleId: bottle.id, locationId: destination, expectedVersion: expectedVersion ?? bottle.stateVersion })}>Confirm physical move</PressButton><label>Your image<input type="file" accept="image/png,image/jpeg,image/webp" disabled={locked} className={COLLECTION_INPUT} onChange={e => { if (accessCurrent()) setFile(e.target.files?.[0]); }}/></label><label>Image meaning<select className={COLLECTION_INPUT} value={photoKind} disabled={locked} onChange={e => details({ photoKind: e.target.value as typeof photoKind })}><option value="exact_bottle">This exact bottle</option><option value="label">Its label</option><option value="representative">Representative image</option></select></label><label>Actual capture date and time<input type="datetime-local" className={COLLECTION_INPUT} value={photoTime} disabled={locked} onChange={e => details({ photoTime: e.target.value })}/></label><label className="flex min-h-11 gap-sm"><input type="checkbox" checked={photoRights} disabled={locked} onChange={e => details({ photoRights: e.target.checked })}/>I created this still image (up to 10 MB and 16 megapixels) and consent to its private storage.</label><PressButton disabled={locked || !file || !photoRights || !photoTime} onClick={() => void upload()}>Save private photograph</PressButton><p className="text-control text-ink-soft">Market price, comparisons and rarity are unavailable until a dated, attributable source is attached.</p></div></ActionIsland>}
 </div>;
}

function CollectionPhoto({photo,bottle,tenantId}:{photo:CollectionWorkspace["photos"][number]|undefined;bottle:CollectionWorkspace["bottles"][number];tenantId:string}){
 const [failed,setFailed]=useState(false);
 return <figure><div className="aspect-[4/3] flex items-center justify-center bg-surface">{photo&&!failed?<Image unoptimized width={800} height={600} className="h-full w-full object-contain" src={`/api/pilot/collection/photo?tenantId=${tenantId}&photoId=${photo.id}`} alt={`${photo.semantics==="exact_bottle"?"Photograph of this bottle":photo.semantics==="label"?"Label photograph":"Representative owner photograph"}: ${bottle.identity.producer_name} ${bottle.identity.wine_name}`} referrerPolicy="no-referrer" onError={()=>setFailed(true)}/>:<div className={styles.photoEmpty}><CapsuleThumb label={`${bottle.identity.vintage_year ?? (bottle.identity.vintage_kind === "non_vintage" ? "NV" : "Vintage unknown")} · ${bottle.identity.volume_ml} ml`} /><p className="px-md text-center text-control text-ink-soft">{failed?"Photograph unavailable":"No owner photograph yet"}</p></div>}</div><figcaption className={`${styles.photoCaption} px-md py-xs text-caption text-ink-soft`}>{photo&&!failed ? <>{photo.semantics==="representative"?"Representative image, not this exact bottle":photo.semantics==="label"?"Label photograph":"Exact bottle photograph"} · captured {new Date(photo.capturedAt).toLocaleDateString()}</> : <span>{failed?"Photograph unavailable":"No owner photograph yet"}</span>}</figcaption></figure>;
}
