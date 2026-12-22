"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { SelectField } from "@/components/terroir-ui/select-field";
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
        if (announce) setNotice("Checked again. Nothing was sent.");
      } catch {
        unreadableRaw.current = raw ?? undefined; setHasUnreadableRaw(raw !== null); setUnreadable(true); setBlocked(true); setReady(false);
        setNotice("The form saved on this device can’t be read. Check again, or keep a copy and start fresh. Nothing was sent.");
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
        setNotice("Started a fresh form. A copy of the unreadable one is kept on this device. Nothing was sent.");
      } catch (error) { if (!controller.signal.aborted && accessCurrent()) setNotice(collectionDraftRepairFailure(error, "form")); }
      finally { if (repairController.current === controller) repairController.current = null; if (!controller.signal.aborted && accessCurrent()) setRepairBusy(false); }
    }
    useEffect(() => { const guard = (event: Event) => { if (blocked && !unreadable) {
        event.preventDefault();
        setNotice("This device can’t save your form yet. Stay on this page until it can.");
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
        setNotice("This device can’t save your changes, so nothing can be sent.");
    } }
    useEffect(()=>{if(!accessCurrent()||!ready||!confirmed||draft.lastConfirmedKey===confirmed.operationKey)return;const kind=confirmed.command.kind;if(kind!=="identity"&&kind!=="location"&&kind!=="add")return;
      const patch=kind==="identity"?{producer:"",wine:"",vintage:"",volume:"750"}:kind==="location"?{locationName:"",parent:""}:{packageId:"",count:"1",addLocation:""};
      queueMicrotask(()=>{if(!accessCurrent())return;const next={...draft,...patch,lastConfirmedKey:confirmed.operationKey};try{const raw=JSON.stringify(next);localStorage.setItem(key,raw);if(localStorage.getItem(key)!==raw)throw new Error();setDraft(next);setNotice("Recorded. The form is ready for the next one.");}catch{setBlocked(true);setNotice("Your change is recorded, but this device can’t save the form. Fix that before the next change.");}});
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
        setNotice("Check the wine, where it came from, whole numbers for quantities, and the consent box.");
    } }
    const disabled = locked || blocked || !ready || repairBusy;

    const field = (label: string, property: "producer" | "wine" | "vintage" | "volume" | "source" | "locationName" | "count") => <label className="grid gap-xs">{label}<input className={COLLECTION_INPUT} value={draft[property]} disabled={disabled} onChange={e => update({ [property]: e.target.value })}/></label>;
    return <ActionIsland label="Grow your collection" hint="Add a wine, a place to keep it, or bottles you own." title="Wines, places and bottles" dirty={repairLocked || blocked && !unreadable} blockedMessage="Confirm the last change, or let this device save the form, before closing this."><div className="grid gap-lg"><p role="status" aria-atomic="true">{notice}</p>{unreadable && <section className="grid gap-sm rounded-card border border-edge p-md"><PressButton disabled={repairBusy} onClick={() => { if (accessCurrent()) recheckSavedForm(true); }}>Check again</PressButton><PressButton disabled={repairLocked || repairBusy || !hasUnreadableRaw} busy={repairBusy} onClick={() => void repairUnreadableForm()}>Keep a copy and start fresh</PressButton><p className="text-control text-ink-soft">A copy is kept on this device first. Only this form starts over; recorded changes stay as they are.</p></section>}{blocked && !unreadable && <PressButton disabled={repairBusy} onClick={() => update({})}>Try saving again</PressButton>}<p className="text-caption text-ink-soft">What you’ve typed is kept on this device when you close this panel.</p><p className="text-control text-ink-soft">What you type from the label stays private to this collection. This preview keeps sample records on this computer only.</p><label className="flex min-h-11 items-start gap-sm"><input type="checkbox" checked={draft.consent} disabled={disabled} onChange={e => update({ consent: e.target.checked })}/><span>I agree to store these wines and bottles in this private collection.</span></label>{field("Original source or label reference", "source")}<fieldset className="grid gap-sm"><legend className="font-serif text-subheading">1. Check the wine</legend>{field("Producer", "producer")}{field("Wine", "wine")}{field("Vintage (year, NV, or leave unknown)", "vintage")}{field("Bottle capacity in ml", "volume")}<PressButton disabled={disabled} onClick={() => void send("identity")}>Save this wine</PressButton></fieldset><fieldset className="grid gap-sm"><legend className="font-serif text-subheading">2. Create an actual place</legend>{field("Place name", "locationName")}<label>Place type<SelectField className={COLLECTION_INPUT} value={draft.locationKind} disabled={disabled} onChange={e => update({ locationKind: e.target.value as typeof draft.locationKind })}><option value="personal_cellar">Cellar</option><option value="room">Room</option><option value="bin">Bin</option></SelectField></label>{draft.locationKind !== "personal_cellar" && <label>Within<SelectField className={COLLECTION_INPUT} value={draft.parent} disabled={disabled} onChange={e => update({ parent: e.target.value })}><option value="">Choose its parent place</option>{data.locations.map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{place(l.id).label} · …{l.id.slice(-8)}</option>)}</SelectField></label>}<PressButton disabled={disabled} onClick={() => void send("location")}>Create confirmed place</PressButton></fieldset><fieldset className="grid gap-sm"><legend className="font-serif text-subheading">3. Add bottles you physically hold</legend><label>Wine<SelectField className={COLLECTION_INPUT} value={draft.packageId} disabled={disabled} onChange={e => update({ packageId: e.target.value })}><option value="">Choose a saved wine</option>{data.identities.map(i => <option key={i.package_id} value={i.package_id}>{i.producer_name} · {i.wine_name} · {i.vintage_year ?? i.vintage_kind} · {i.volume_ml} ml</option>)}</SelectField></label>{field("Whole bottles (1–100)", "count")}<label>Confirmed physical place<SelectField className={COLLECTION_INPUT} value={draft.addLocation} disabled={disabled} onChange={e => update({ addLocation: e.target.value })}><option value="">Choose a place</option>{data.locations.map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{place(l.id).label} · …{l.id.slice(-8)}</option>)}</SelectField></label><PressButton disabled={disabled} onClick={() => void send("add")}>Confirm bottles in this place</PressButton></fieldset><PressButton disabled={locked || !ready} onClick={() => update(empty)}>Clear edited form</PressButton></div></ActionIsland>;
}
