"use client";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { createWorkspaceAccess, WorkspaceAccessContext, useWorkspaceAccess } from "../service/workspace-access";
import { ChevronDown, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useMemo, useLayoutEffect, startTransition } from "react";
import { z } from "zod";
import { collectionScopeSchema } from "@/domains/pilot/collection/contract";
import { collectionStorageKey,readCollectionJournal } from "@/domains/pilot/collection/recovery";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { canonicalCollectionRequest,collectionRequestSchema, collectionWorkspaceSchema, type CollectionCommand, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { CollectionGate, type CollectionBlock } from "./collection-gate";
import { choiceNames, choiceTails, vintageWords } from "./choice-names";
import { BottleRow, CollectionHead } from "./collection-view";
import { GoneLink } from "./history-link";
import { HistoryDownload } from "../bottles/history-download";
import { CollectionStatusChips, countIndexedStatuses, indexPrimaryPhotos } from "./collection-filters";
import { BottlePanel, type PhotoKind } from "./bottle-panel";
import { CollectionForms, COLLECTION_INPUT } from "./collection-forms";
import { useCollectionOperation } from "./use-collection-operation";
const detailSchema = z.strictObject({ selected: collectionScopeSchema.shape.tenantId.nullable(), destination: z.string(), expectedVersion: z.number().int().nonnegative().nullable(), photoKind: z.enum(["exact_bottle", "label", "representative"]), photoRights: z.boolean(), photoTime: z.string() });
import { indexCollectionBottles, matchIndexedBottles, resolveCollectionPlaces, sortIndexedBottles, type InventorySort } from "./inventory-export";
import { InventoryExportControl } from "./inventory-export-control";
import { collectionDraftRepairFailure, preserveAndResetCollectionDraft } from "./draft-repair";
const PHOTO_HELD = "Your photo isn’t saved yet. Save it or remove it before leaving.";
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
    const surface = useRef<HTMLDivElement>(null), top = useRef(0);
    const lastContext = useRef<Pick<CollectionWorkspace, "actorUserId" | "scope"> | null>(null);
    const [retained, setRetained] = useState(false);
    /** A hidden page is short, so the browser goes to its top. This is called just before. */
    const keepPlace = useCallback(() => { if (surface.current && !surface.current.hidden) top.current = window.scrollY; }, []);
    const refresh = useCallback(() => { keepPlace(); access.invalidate(); setBlock(null); setRequest(value => ({ ...value, revision: value.revision + 1 })); }, [access, keepPlace]);
    useEffect(() => {
        const changed = (event: Event) => {
            access.invalidate(); keepPlace();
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
    }, [access, keepPlace]);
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
                const before = lastContext.current;
                if (before?.actorUserId !== parsed.data.actorUserId || before.scope.tenantId !== parsed.data.scope.tenantId) top.current = 0;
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
    const hidden = request.visibility && !available;
    useLayoutEffect(() => {
        if (hidden && !empty) return;
        // Whoever finds another page starts at the top of it.
        if (!empty && top.current > 0) window.scrollTo(0, top.current);
        top.current = 0;
    }, [hidden, empty]);
    if (empty)
        return <CollectionGate block={data ? null : block} retained={retained} refresh={refresh}/>;
    return <><section hidden={available}><p role="status">{notice || "Checking your access…"}</p>{resolved?.revision === request.revision && <PressButton onClick={refresh}>Try again</PressButton>}</section>
        <div ref={surface} hidden={hidden} inert={hidden} aria-hidden={hidden || undefined}>
            <WorkspaceAccessContext.Provider value={lease}><CollectionWorkspaceView key={`${data.value.actorUserId}:${data.value.scope.actorId}:${data.value.scope.tenantId}`} data={data.value} refresh={refresh} available={available} shown={!hidden}/></WorkspaceAccessContext.Provider>
        </div></>;
}

function CollectionWorkspaceView({ data, refresh, available, shown }: {
    data: CollectionWorkspace;
    refresh: () => void;
    available: boolean;
    /** Whether the person can see this. After a failed read they can, and then nothing of it can be sent. */
    shown: boolean;
}) {
    const accessCurrent = useWorkspaceAccess();
    const operation = useCollectionOperation(data, refresh);
    const [query, setQuery] = useState("");
    const [locationFilter, setLocationFilter] = useState("");
    const [opened, setOpened] = useState<string | null>(null);
    const [statusFilter, setStatusFilter] = useState("");
    // A bottle asked for while another still holds unsent work. Nothing is dropped until that is confirmed.
    const [switchTo, setSwitchTo] = useState<string | null>(null);
    const [sort, setSort] = useState<InventorySort>("wine");
    const [selected, setSelected] = useState<string | null>(null);
    const [destination, setDestination] = useState("");
    const [photoKind, setPhotoKind] = useState<PhotoKind>("exact_bottle");
    const [photoRights, setPhotoRights] = useState(false);
    const [photoTime, setPhotoTime] = useState("");
    const [file, setFile] = useState<File | undefined>();
    const [fileKey, setFileKey] = useState(0);
    const [retryFile,setRetryFile]=useState<File|undefined>();
    const [notice, setNotice] = useState("");
    const photoBusy = useRef<object | null>(null);
    const [photoPreparing, setPhotoPreparing] = useState(false);
    useEffect(() => { if (accessCurrent()) { photoBusy.current = null; startTransition(() => setPhotoPreparing(false)); } }, [accessCurrent]);
    const [expectedVersion, setExpectedVersion] = useState<number | null>(null);
    const [detailReady, setDetailReady] = useState(false);
    const [detailBlocked, setDetailBlocked] = useState(false);
    const [detailUnreadable, setDetailUnreadable] = useState(false);
    const detailRaw = useRef<string | undefined>(undefined);
    const [hasDetailRaw, setHasDetailRaw] = useState(false);
    const operationStarted = useRef(false);
    // The last change this screen really sent. Another open tab shares the saved record, but not this.
    const sentKey = useRef<string | null>(null);
    // The photo that went with it, until the answer says it is stored. The next one is another file.
    const sentPhoto = useRef<File | null>(null);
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
        setPhotoKind(d?.photoKind ?? "exact_bottle"); setPhotoRights(false); setPhotoTime(d?.photoTime ?? "");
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
        // Consent is for the photo in hand, and a file can’t be kept on the device, so neither is saved.
        const raw = JSON.stringify(detailSchema.parse({ ...d, photoRights: false }));
        localStorage.setItem(detailKey, raw);
        if (localStorage.getItem(detailKey) !== raw)
            throw new Error();
        setDetailBlocked(false); setDetailUnreadable(false); setDetailReady(true);
    }
    catch {
        setDetailBlocked(true);
        setNotice("This device can’t save your changes, so nothing can be sent.");
    } }
    function chooseFile(next: File | undefined) { if (next ? !accessCurrent() : !shown) return; setFile(next); if (file || !next) setPhotoRights(false); if (!next) { setFileKey(value => value + 1); setNotice(said => said === PHOTO_HELD ? "" : said); } }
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
    function follow(next: { destination?: string; expectedVersion?: number; photoKind?: PhotoKind; photoRights?: false; photoTime?: string }) {
        let mine = false;
        try {
            const raw = localStorage.getItem(detailKey);
            mine = raw === null || JSON.stringify({ ...detailSchema.parse(JSON.parse(raw)), photoRights: false }) === JSON.stringify(detailSchema.parse({ selected, destination, expectedVersion, photoKind, photoRights: false, photoTime }));
        } catch { /* Unreadable details are not this screen's to replace. */ }
        if (mine) details(next);
        else { if (next.destination !== undefined) setDestination(next.destination); if (next.expectedVersion !== undefined) setExpectedVersion(next.expectedVersion); if (next.photoKind !== undefined) setPhotoKind(next.photoKind); if (next.photoRights !== undefined) setPhotoRights(false); if (next.photoTime !== undefined) setPhotoTime(next.photoTime); }
    }
    useEffect(() => {
        const confirmed = confirmedRequest?.command;
        if (confirmedRequest?.operationKey !== sentKey.current || confirmed?.kind !== "move" || !detailReady || detailBlocked || selected !== confirmed.bottleId || destination !== confirmed.locationId || expectedVersion !== confirmed.expectedVersion || !accessCurrent()) return;
        queueMicrotask(() => { if (accessCurrent()) follow({ destination: "", expectedVersion: confirmed.expectedVersion + 1 }); });
    });
    // A photo this screen sent is stored now: put the file down so it can't be sent twice.
    useEffect(() => {
        const confirmed = confirmedRequest?.command;
        if (!file || file !== sentPhoto.current || confirmedRequest?.operationKey !== sentKey.current || confirmed?.kind !== "photo" || selected !== confirmed.bottleId || !detailReady || detailBlocked || !accessCurrent()) return;
        queueMicrotask(() => { if (!accessCurrent() || file !== sentPhoto.current) return; sentPhoto.current = null; chooseFile(undefined); follow({ photoKind: "exact_bottle", photoRights: false, photoTime: "" }); });
    });
    const searchIndex = useMemo(() => indexCollectionBottles(data), [data]);
    const matched = useMemo(() => matchIndexedBottles(searchIndex, query, locationFilter), [searchIndex, query, locationFilter]);
    const statusCounts = useMemo(() => countIndexedStatuses(matched), [matched]);
    const visible = useMemo(() => sortIndexedBottles(matched, statusFilter, sort), [matched, statusFilter, sort]);
    const primaryPhotos = useMemo(() => indexPrimaryPhotos(data.photos), [data.photos]);
    const searchInput = useRef<HTMLInputElement>(null);
    const activeControls = Number(Boolean(locationFilter)) + Number(sort !== "wine");
    const unsent = !!bottle && (!!file || !!destination || !!photoTime || photoKind !== "exact_bottle");
    if (switchTo && !unsent) setSwitchTo(null);
    // The chosen bottle keeps its row when a filter would hide it, as long as its form is open or holds something.
    const kept = bottle && !visible.includes(bottle) && (opened === bottle.id || unsent || operation.pending) ? bottle : null;
    const rows = kept ? [...visible, kept] : visible;
    const filtered = !!(query || locationFilter || statusFilter);
    const held = useMemo(() => {
        const resolve = resolveCollectionPlaces(data), counts = new Map<string, number>();
        for (const item of data.bottles) for (const id of new Set([item.locationId, ...resolve(item.locationId).ids])) counts.set(id, (counts.get(id) ?? 0) + 1);
        return counts;
    }, [data]);
    const resultsHeading = useRef<HTMLHeadingElement>(null), told = useRef<HTMLParagraphElement>(null);
    function showResults(placeId: string) {
        setLocationFilter(placeId); setQuery(""); setStatusFilter("");
        resultsHeading.current?.focus({ preventScroll: true }); resultsHeading.current?.scrollIntoView({ block: "start" });
    }
    useEffect(() => { const guard = (e: Event) => { if (operation.blocked && operationStarted.current || detailBlocked && !detailUnreadable || photoBusy.current) {
        e.preventDefault();
        setNotice("Keep this page open until your change is saved on this device.");
        told.current?.scrollIntoView?.({ block: "center" });
    } }; window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard); }, [operation.blocked, detailBlocked, detailUnreadable]);
    // While the page is hidden the photo can’t be removed, so then it must not hold anyone here.
    useEffect(() => { if (!file || !shown) return; const guard = (e: Event) => { if (e.defaultPrevented) return; e.preventDefault(); setNotice(PHOTO_HELD); told.current?.scrollIntoView?.({ block: "center" }); }; window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard); }, [file, shown]);
    useEffect(() => { if (!operation.pending && !file)
        return; const guard = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard); }, [operation.pending, file]);
    async function submit(command: CollectionCommand) { if (!accessCurrent() || locked)
        return; setNotice("");const request = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: crypto.randomUUID(), command }); operationStarted.current = true; setOperationInitiated(true); await operation.send(request, undefined, () => { sentKey.current = request.operationKey; }); }
    async function upload() { if (!accessCurrent() || !bottle || !file || locked || !photoRights || photoBusy.current)
        return; const attempt = {}; photoBusy.current = attempt;setNotice(""); setPhotoPreparing(true); try {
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
        operationStarted.current = true; setOperationInitiated(true); await operation.send(request, file, () => { sentKey.current = request.operationKey; sentPhoto.current = file; });
    }
    catch {
        if (accessCurrent()) setNotice("The photo couldn’t be checked, so it wasn’t added. Use your own PNG, JPEG or WebP, up to 10 MB and 16 megapixels, with the date and time it was taken.");
    }
    finally {
        // Also when the access went meanwhile: nothing is being checked any more, so it must not hold the page.
        if (photoBusy.current === attempt) { photoBusy.current = null; setPhotoPreparing(false); }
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
    function choose(id: string, discard = false) { if (!accessCurrent()) return; if (locked) {
        setNotice("Finish the change that’s waiting before choosing another bottle.");
        return;
    } if (unsent && !discard) { setSwitchTo(id); return; }
      setSwitchTo(null); setOpened(id); details({ selected: id, destination: "", expectedVersion: data.bottles.find(b => b.id === id)?.stateVersion ?? null, photoKind: "exact_bottle", photoRights: false, photoTime: "" }); setFile(undefined); setFileKey(value => value + 1); setNotice(""); }
    // A finished change stays busy until the read after it, which can fail. Only one on its way still has the photo.
    const sending = available && operation.busy;
    const panel = bottle && <BottlePanel bottle={bottle} defaultOpen={opened === bottle.id} onOpenChange={next => { setOpened(next ? bottle.id : null); if (!next && kept && !unsent) resultsHeading.current?.focus(); }}
        pending={operation.pending} locked={locked} photoHeld={!shown || sending || photoPreparing || detailRepairBusy} changed={bottleChanged} placeName={locationWords(bottle.locationId)}
        places={data.locations.map(l => ({ id: l.id, name: locationChoice(l.id), available: place(l.id).available }))} draft={{ destination, photoKind, photoRights, photoTime }} onDraft={details}
        onChecked={() => details({ destination: "", expectedVersion: bottle.stateVersion })} onMove={() => void submit({ version: 1, kind: "move", bottleId: bottle.id, locationId: destination, expectedVersion: expectedVersion ?? bottle.stateVersion })}
        file={file} fileKey={fileKey} onFile={chooseFile} onSavePhoto={() => void upload()}/>;
    const placeTitle = (l: CollectionWorkspace["locations"][number]) => place(l.id).available ? locationChoice(l.id) : `${l.name} · place unavailable`;
    const total = locationFilter ? held.get(locationFilter) ?? 0 : data.bottles.length;
    return <div className="grid gap-xl"><CollectionHead data={data}/><CollectionForms data={data} locked={locked} repairLocked={operation.busy || operation.pending || operation.blocked && operationInitiated || photoPreparing || detailRepairBusy} submit={submit} reread={operation.reread} confirmed={operation.journal?.status==="confirmed"?operation.journal.request:null}/><p ref={told} role="status" aria-atomic="true">{notice || operation.notice}</p>{operation.blocked && !operationInitiated && <PressButton onClick={refresh}>Check again</PressButton>}{detailUnreadable && <section className="grid gap-sm rounded-card border border-edge p-md" aria-label="Saved bottle details"><PressButton disabled={detailRepairBusy} onClick={() => { if (accessCurrent()) recheckBottleDetails(); }}>Check again</PressButton><PressButton disabled={operation.busy || operation.pending || photoPreparing || detailRepairBusy || !hasDetailRaw} busy={detailRepairBusy} onClick={() => void repairBottleDetails()}>Keep a copy and start fresh</PressButton><p className="text-control text-ink-soft">A copy is kept on this device first. Only the bottle details form starts over; recorded changes stay as they are.</p></section>}{detailBlocked && !detailUnreadable && <PressButton disabled={operation.busy || photoPreparing} onClick={() => details({})}>Try saving again</PressButton>}{locked&&<p className="text-control text-ink-soft">You can choose a bottle again once the last change is confirmed.</p>}{operation.pending && <section className="grid gap-sm rounded-card border border-edge bg-surface-raised p-md"><h2 className="font-serif text-subheading">Change not confirmed yet</h2><p className="break-all text-control">{operation.journal?.request.command.kind} · {operation.journal?.request.operationKey}</p><p className="text-control">Sending again uses exactly what you entered, so it can’t be recorded twice. If a photo hadn’t finished uploading, choose the same file again.</p>{operation.journal?.request.command.kind === "photo" && <label>Original image for retry<input type="file" accept="image/png,image/jpeg,image/webp" className={COLLECTION_INPUT} disabled={!available} onChange={e => { if (accessCurrent()) setRetryFile(e.target.files?.[0]); }}/></label>}<PressButton busy={operation.busy} disabled={operation.blocked} onClick={() => void retry()}>Check and send again</PressButton>{operation.journal?.status === "rejected" && <PressButton onClick={operation.discardRejected}>Got it, reload my collection</PressButton>}</section>}
 <section aria-labelledby="bottles-heading" className="grid gap-md"><h2 id="bottles-heading" ref={resultsHeading} tabIndex={-1} className="w-fit font-serif text-[2rem] font-extrabold leading-none tracking-tight focus-ring">Bottles</h2>
  <div className="relative">
    <label className="grid gap-xs"><span className="sr-only">Search wine, vintage, place or bottle ID</span><input ref={searchInput} className={`${COLLECTION_INPUT} rounded-pill px-lg [&::-webkit-search-cancel-button]:appearance-none ${query ? "pr-12" : ""}`} type="search" placeholder="Wine, vintage or place" value={query} onChange={e => setQuery(e.target.value)}/></label>
    {query ? <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); searchInput.current?.focus(); }} className="absolute right-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"><X size={20} strokeWidth={2} aria-hidden="true" /></button> : null}
  </div>
  {data.bottles.length > 0 ? <CollectionStatusChips value={statusFilter} counts={statusCounts} onChange={setStatusFilter} /> : null}
  <details className="group border-0 pt-0"><summary className="flex min-h-11 w-fit list-none cursor-pointer items-center gap-xs text-control font-semibold underline underline-offset-4 focus-ring [&::-webkit-details-marker]:hidden"><ChevronDown size={18} strokeWidth={2} aria-hidden="true" className="shrink-0 text-ink-soft transition-transform group-open:rotate-180 motion-reduce:transition-none" /><span>Sort or filter</span>{activeControls > 0 ? <span className="rounded-pill bg-surface-raised px-sm py-3xs text-body-sm font-medium text-ink-soft no-underline">{activeControls} active</span> : null}</summary><div className="grid gap-md pt-sm sm:grid-cols-2">
    <label className="grid gap-xs">Place<SelectField className={COLLECTION_INPUT} value={locationFilter} onChange={e => setLocationFilter(e.target.value)}><option value="">All places</option>{data.locations.map(l => <option key={l.id} value={l.id}>{placeTitle(l)}</option>)}</SelectField></label>
    <label className="grid gap-xs">Sort bottles<SelectField className={COLLECTION_INPUT} value={sort} onChange={e => setSort(e.target.value as InventorySort)}><option value="wine">Wine A–Z</option><option value="location">Place A–Z</option><option value="vintage">Vintage newest first</option><option value="status">Status A–Z</option></SelectField></label></div></details>
  <p role="status" aria-atomic="true" className="text-control text-ink-soft">Showing {visible.length} of {total} {total === 1 ? "bottle" : "bottles"}{locationFilter ? ` in ${locationWords(locationFilter)}` : ""}</p>
  {filtered && <button type="button" className="min-h-11 w-fit text-control font-semibold underline underline-offset-4 focus-ring" onClick={() => showResults("")}>Show all bottles</button>}
  <ul className="divide-y divide-rule-strong border-y border-rule-strong">{rows.map(b => <li key={b.id}><BottleRow bottle={b} data={data} place={locationWords(b.locationId)} tail={bottleTail(b.id)} locked={locked} selected={selected === b.id} primaryPhoto={primaryPhotos.get(b.id) ?? null} onChoose={() => choose(b.id)}>{b === kept && <p className="text-control text-ink-soft">{opened === b.id ? "Outside your filter. It stays here while it’s open." : "Outside your filter. It stays here until its change is finished."}</p>}{selected === b.id ? panel : null}
    {switchTo === b.id && bottle && selected !== b.id && <div role="alert" className="grid gap-sm rounded-card bg-risk-wash p-md text-control text-risk-ink"><p>You have unsent work for {[bottle.identity.producer_name, bottle.identity.wine_name, vintageWords(bottle.identity), locationWords(bottle.locationId), bottleTail(bottle.id)].filter(Boolean).join(", ")}. Opening this bottle discards it.</p><div className="flex flex-wrap gap-sm"><PressButton disabled={locked} onClick={() => choose(b.id, true)}>Discard and open this</PressButton><PressButton onClick={event => { event.currentTarget.closest("article")?.querySelector<HTMLElement>("[data-choose]")?.focus(); setSwitchTo(null); }}>Keep my work</PressButton></div></div>}</BottleRow></li>)}</ul>
  {visible.length===0&&<p>{data.bottles.length ? "No bottles match." : "Add your first bottle with “Grow your collection”."}</p>}<GoneLink tenantId={data.scope.tenantId}/></section>
 {data.locations.length > 0 && <section className="grid gap-md" aria-labelledby="cellar-heading"><h2 id="cellar-heading" className="font-serif text-[2rem] font-extrabold leading-none tracking-tight">Places</h2>
  {data.locations.some(l => l.parentId) && <p className="text-control text-ink-soft">Each place also counts the places inside it.</p>}
  <ul className="divide-y divide-rule-strong border-y border-rule-strong">{data.locations.map(l => { const count = held.get(l.id) ?? 0; return <li key={l.id}><button type="button" aria-pressed={locationFilter === l.id} className="flex min-h-[70px] w-full items-center justify-between gap-md px-xs py-sm text-left focus-ring aria-pressed:bg-surface-inverse aria-pressed:text-on-inverse" onClick={() => showResults(locationFilter === l.id ? "" : l.id)}><span className="min-w-0 break-words font-serif text-2xl font-bold leading-tight tracking-tight">{placeTitle(l)}<span className="block font-sans text-control font-medium tracking-normal first-letter:uppercase">{l.kind.replaceAll("_", " ")}</span></span><span className="shrink-0 font-serif text-3xl font-extrabold tabular-nums">{count}<span className="sr-only"> {count === 1 ? "bottle" : "bottles"}</span></span></button></li>; })}</ul></section>}
 <InventoryExportControl data={data}/>
 <section className="rounded-card border border-edge p-md" aria-label="Copy of every history"><HistoryDownload accountId={data.actorUserId} bottleId={null}/></section>
 </div>;
}
