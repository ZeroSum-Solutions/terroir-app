"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CollectionCommand, CollectionWorkspace, CollectionRequest } from "@/domains/pilot/collection/contract";
import { collectionDraftRepairFailure, preserveAndResetCollectionDraft } from "./draft-repair";
import { resolveCollectionPlaces } from "./inventory-export";
import { collectionStorageKey } from "@/domains/pilot/collection/recovery";
export const COLLECTION_INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
const draftSchema = z.strictObject({ producer: z.string(), wine: z.string(), vintage: z.string(), volume: z.string(), source: z.string(), consent: z.boolean(), locationName: z.string(), parent: z.string(), locationKind: z.enum(["personal_cellar", "room", "bin"]), packageId: z.string(), count: z.string(), addLocation: z.string(), lastConfirmedKey:z.string() });
const empty: z.infer<typeof draftSchema> = { producer: "", wine: "", vintage: "", volume: "750", source: "", consent: false, locationName: "", parent: "", locationKind: "personal_cellar", packageId: "", count: "1", addLocation: "", lastConfirmedKey:"" };
export function CollectionForms({ data, locked, repairLocked = locked, submit, confirmed }: {
    data: CollectionWorkspace;
    locked: boolean;
    repairLocked?: boolean;
    submit: (command: CollectionCommand) => Promise<void>;
    confirmed: CollectionRequest|null;
}) {
    const accessCurrent = useWorkspaceAccess();
    const place = resolveCollectionPlaces(data);
    const [draft, setDraft] = useState(empty);
    const [ready, setReady] = useState(false);
    const [blocked, setBlocked] = useState(false);
    const [unreadable, setUnreadable] = useState(false);
    const unreadableRaw = useRef<string | undefined>(undefined);
    const [hasUnreadableRaw, setHasUnreadableRaw] = useState(false);
    const repairController = useRef<AbortController | null>(null);
    const [repairBusy, setRepairBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const key = `${collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId)}:form`;
    const recheckSavedForm = useCallback((announce = false) => {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(key);
        const recovered = raw !== null ? draftSchema.parse(JSON.parse(raw)) : empty;
        setDraft(recovered); setReady(true); setBlocked(false); setUnreadable(false); unreadableRaw.current = undefined; setHasUnreadableRaw(false);
        if (announce) setNotice("Saved form rechecked. No operation was submitted.");
      } catch {
        unreadableRaw.current = raw ?? undefined; setHasUnreadableRaw(raw !== null); setUnreadable(true); setBlocked(true); setReady(false);
        setNotice("Your saved form could not be read. Recheck storage, or preserve the unreadable form before starting fresh. You can leave this workspace; nothing was submitted.");
      }
    }, [key]);
    useEffect(() => { let alive = true; queueMicrotask(() => { if (alive) recheckSavedForm(); }); return () => { alive = false; }; }, [recheckSavedForm]);
    useEffect(() => { const cancel = () => { repairController.current?.abort(); repairController.current = null; setRepairBusy(false); }; window.addEventListener("terroir:session-changed", cancel); return () => { cancel(); window.removeEventListener("terroir:session-changed", cancel); }; }, []);
    async function repairUnreadableForm() {
      if (!accessCurrent() || repairLocked || !unreadable || unreadableRaw.current === undefined || repairController.current) return;
      const controller = new AbortController(); repairController.current = controller; setRepairBusy(true);
      try {
        await preserveAndResetCollectionDraft(data, "form", unreadableRaw.current, JSON.stringify(draftSchema.parse(empty)), localStorage, controller.signal);
        if (controller.signal.aborted || !accessCurrent()) return;
        unreadableRaw.current = undefined; setHasUnreadableRaw(false); setDraft(empty); setReady(true); setBlocked(false); setUnreadable(false);
        setNotice("Started a fresh form. The exact unreadable original remains preserved in this account's scoped storage. No operation was submitted.");
      } catch (error) { if (!controller.signal.aborted && accessCurrent()) setNotice(collectionDraftRepairFailure(error, "form")); }
      finally { if (repairController.current === controller) repairController.current = null; if (!controller.signal.aborted && accessCurrent()) setRepairBusy(false); }
    }
    useEffect(() => { const guard = (event: Event) => { if (blocked && !unreadable) {
        event.preventDefault();
        setNotice("Restore draft storage before leaving this workspace.");
    } }; window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard); }, [blocked, unreadable]);
    function update(patch: Partial<typeof empty>) { if (!accessCurrent()) return; const next = { ...draft, ...patch }; setDraft(next); try {
        const raw = JSON.stringify(next);
        localStorage.setItem(key, raw);
        if (localStorage.getItem(key) !== raw)
            throw new Error();
        setBlocked(false); setUnreadable(false); setReady(true);
    }
    catch {
        setBlocked(true);
        setNotice("Your edited draft cannot be retained. No operation can submit.");
    } }
    useEffect(()=>{if(!accessCurrent()||!ready||!confirmed||draft.lastConfirmedKey===confirmed.operationKey)return;const kind=confirmed.command.kind;if(kind!=="identity"&&kind!=="location"&&kind!=="add")return;
      const patch=kind==="identity"?{producer:"",wine:"",vintage:"",volume:"750"}:kind==="location"?{locationName:"",parent:""}:{packageId:"",count:"1",addLocation:""};
      queueMicrotask(()=>{if(!accessCurrent())return;const next={...draft,...patch,lastConfirmedKey:confirmed.operationKey};try{const raw=JSON.stringify(next);localStorage.setItem(key,raw);if(localStorage.getItem(key)!==raw)throw new Error();setDraft(next);setNotice(`${kind} confirmed. Prepare fresh entries for another operation.`);}catch{setBlocked(true);setNotice("The receipt was confirmed, but edited-form storage needs repair before another operation.");}});
    },[ready,confirmed,draft,key,accessCurrent]);
    async function send(kind: "identity" | "location" | "add") { if (!accessCurrent() || locked || blocked || !ready || repairBusy) return; try {
        if (kind === "identity") {
            if (!draft.consent)
                throw new Error();
            await submit({ version: 1, kind, producerName: draft.producer, wineName: draft.wine, vintageKind: draft.vintage === "NV" ? "non_vintage" : draft.vintage ? "year" : "unknown", vintageYear: draft.vintage && draft.vintage !== "NV" ? Number(draft.vintage) : null, volumeMl: Number(draft.volume), sourceRef: draft.source, rights: "owner-created", consent: true, consentVersion: "collection-v1" });
        }
        else if (kind === "location")
            await submit({ version: 1, kind, name: draft.locationName, locationKind: draft.locationKind, parentLocationId: draft.locationKind === "personal_cellar" ? null : draft.parent });
        else {
            if (!draft.consent)
                throw new Error();
            await submit({ version: 1, kind, packageId: draft.packageId, packageCount: Number(draft.count), locationId: draft.addLocation, sourceRef: draft.source, consent: true, consentVersion: "collection-v1" });
        }
    }
    catch {
        setNotice("Check the reviewed identity, original source, whole quantities and private-storage consent.");
    } }
    const disabled = locked || blocked || !ready || repairBusy;

    const field = (label: string, property: "producer" | "wine" | "vintage" | "volume" | "source" | "locationName" | "count") => <label className="grid gap-xs">{label}<input className={COLLECTION_INPUT} value={draft[property]} disabled={disabled} onChange={e => update({ [property]: e.target.value })}/></label>;
    return <ActionIsland label="Grow your collection" title="Reviewed private inventory" dirty={repairLocked || blocked && !unreadable} blockedMessage="Confirm the retained operation or retain your edited form before closing."><div className="grid gap-lg"><p role="status" aria-atomic="true">{notice}</p>{unreadable && <section className="grid gap-sm rounded-card border border-edge p-md"><PressButton disabled={repairBusy} onClick={() => { if (accessCurrent()) recheckSavedForm(true); }}>Recheck saved collection form</PressButton><PressButton disabled={repairLocked || repairBusy || !hasUnreadableRaw} busy={repairBusy} onClick={() => void repairUnreadableForm()}>Preserve unreadable form and start fresh</PressButton><p className="text-control text-ink-soft">This action keeps the original bytes before resetting only this account’s edited form. Retained ledger operations stay unchanged.</p></section>}{blocked && !unreadable && <PressButton disabled={repairBusy} onClick={() => update({})}>Retry retaining edited collection form</PressButton>}<p className="text-caption text-ink-soft">Edited forms are kept on this browser. Closing this panel does not discard them.</p><p className="text-control text-ink-soft">Your own label transcription stays private. Names do not merge into a public wine identity. This preview stores synthetic records locally.</p><label className="flex min-h-11 items-start gap-sm"><input type="checkbox" checked={draft.consent} disabled={disabled} onChange={e => update({ consent: e.target.checked })}/><span>I agree to store my reviewed identity and inventory in this private collection (collection-v1).</span></label>{field("Original source or label reference", "source")}<fieldset className="grid gap-sm"><legend className="font-serif text-subheading">1. Review a wine identity</legend>{field("Producer", "producer")}{field("Wine", "wine")}{field("Vintage (year, NV, or leave unknown)", "vintage")}{field("Bottle capacity in ml", "volume")}<PressButton disabled={disabled} onClick={() => void send("identity")}>Save private identity</PressButton></fieldset><fieldset className="grid gap-sm"><legend className="font-serif text-subheading">2. Create an actual place</legend>{field("Place name", "locationName")}<label>Place type<select className={COLLECTION_INPUT} value={draft.locationKind} disabled={disabled} onChange={e => update({ locationKind: e.target.value as typeof draft.locationKind })}><option value="personal_cellar">Cellar</option><option value="room">Room</option><option value="bin">Bin</option></select></label>{draft.locationKind !== "personal_cellar" && <label>Within<select className={COLLECTION_INPUT} value={draft.parent} disabled={disabled} onChange={e => update({ parent: e.target.value })}><option value="">Choose its parent place</option>{data.locations.map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{place(l.id).label} · …{l.id.slice(-8)}</option>)}</select></label>}<PressButton disabled={disabled} onClick={() => void send("location")}>Create confirmed place</PressButton></fieldset><fieldset className="grid gap-sm"><legend className="font-serif text-subheading">3. Add bottles you physically hold</legend><label>Reviewed identity<select className={COLLECTION_INPUT} value={draft.packageId} disabled={disabled} onChange={e => update({ packageId: e.target.value })}><option value="">Choose a saved identity</option>{data.identities.map(i => <option key={i.package_id} value={i.package_id}>{i.producer_name} · {i.wine_name} · {i.vintage_year ?? i.vintage_kind} · {i.volume_ml} ml</option>)}</select></label>{field("Whole bottles (1–100)", "count")}<label>Confirmed physical place<select className={COLLECTION_INPUT} value={draft.addLocation} disabled={disabled} onChange={e => update({ addLocation: e.target.value })}><option value="">Choose a place</option>{data.locations.map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{place(l.id).label} · …{l.id.slice(-8)}</option>)}</select></label><PressButton disabled={disabled} onClick={() => void send("add")}>Confirm bottles in this place</PressButton></fieldset><PressButton disabled={locked || !ready} onClick={() => update(empty)}>Clear edited form</PressButton></div></ActionIsland>;
}
