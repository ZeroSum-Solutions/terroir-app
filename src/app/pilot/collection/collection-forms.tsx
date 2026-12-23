"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { SelectField } from "@/components/terroir-ui/select-field";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CollectionCommand, CollectionWorkspace, CollectionRequest } from "@/domains/pilot/collection/contract";
import { collectionDraftRepairFailure, preserveAndResetCollectionDraft } from "./draft-repair";
import { resolveCollectionPlaces } from "./inventory-export";
import { choiceNames, vintageWords } from "./choice-names";
import { CHECKED_FIELDS, checkCollectionStep, type CheckedField, type CollectionStep, type FieldProblems } from "./collection-form-check";
import { collectionStorageKey, readCollectionJournal } from "@/domains/pilot/collection/recovery";
export const COLLECTION_INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
const draftSchema = z.strictObject({ producer: z.string(), wine: z.string(), vintage: z.string(), volume: z.string(), source: z.string(), consent: z.boolean(), locationName: z.string(), parent: z.string(), locationKind: z.enum(["personal_cellar", "room", "bin"]), packageId: z.string(), count: z.string(), addLocation: z.string(), lastConfirmedKey:z.string() });
const empty: z.infer<typeof draftSchema> = { producer: "", wine: "", vintage: "", volume: "750", source: "", consent: false, locationName: "", parent: "", locationKind: "personal_cellar", packageId: "", count: "1", addLocation: "", lastConfirmedKey:"" };
export function CollectionForms({ data, locked, repairLocked = locked, submit, reread, confirmed }: {
    data: CollectionWorkspace;
    locked: boolean;
    repairLocked?: boolean;
    submit: (command: CollectionCommand) => Promise<void>;
    confirmed: CollectionRequest|null;
    /** Reads this device’s saved operation again, after the saved form turned out to have moved on in another window. */
    reread: () => void;
}) {
    const accessCurrent = useWorkspaceAccess();
    const place = resolveCollectionPlaces(data);
    const placeName = useMemo(() => { const resolve = resolveCollectionPlaces(data); return choiceNames(data.locations.map(l => ({ id: l.id, name: resolve(l.id).label }))); }, [data]);
    const wineName = useMemo(() => choiceNames(data.identities.map(i => ({ id: i.package_id, name: `${i.producer_name} · ${i.wine_name} · ${vintageWords(i)} · ${i.volume_ml} ml` }))), [data]);
    const [draft, setDraft] = useState(empty);
    const [notice, setNotice] = useState("");
    // Field problems are only for this visit. They are never part of the saved form.
    const [problems, setProblems] = useState<FieldProblems>({});
    const formId = useId();
    const fieldId = (name: CheckedField) => `${formId}-${name}`;
    const focusFirstProblem = useRef(false);
    useEffect(() => {
      if (!focusFirstProblem.current) return;
      focusFirstProblem.current = false;
      const first = CHECKED_FIELDS.find(name => problems[name]);
      if (!first) return;
      document.getElementById(`${formId}-${first}`)?.focus();
      // Focus says nothing when the person is already in that field, so the status line says it too.
      queueMicrotask(() => setNotice(`Nothing was sent. ${problems[first]}`));
    }, [problems, formId]);
    const [ready, setReady] = useState(false);
    const [blocked, setBlocked] = useState(false);
    const [unreadable, setUnreadable] = useState(false);
    const unreadableRaw = useRef<string | undefined>(undefined);
    const [hasUnreadableRaw, setHasUnreadableRaw] = useState(false);
    const repairController = useRef<AbortController | null>(null);
    const [repairBusy, setRepairBusy] = useState(false);
    const key = `${collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId)}:form`;
    // The saved form exactly as this window last read or wrote it. Another window's change shows up as a difference.
    const lastRaw = useRef<string | null | undefined>(undefined);
    const recheckSavedForm = useCallback((announce = false) => {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(key); lastRaw.current = raw;
        const recovered = raw !== null ? draftSchema.parse(JSON.parse(raw)) : empty;
        setDraft(recovered); setReady(true); setBlocked(false); setUnreadable(false); unreadableRaw.current = undefined; setHasUnreadableRaw(false);
        if (announce) setNotice("Checked again. Nothing was sent.");
      } catch {
        unreadableRaw.current = raw ?? undefined; setHasUnreadableRaw(raw !== null); setUnreadable(true); setBlocked(true); setReady(false);
        setNotice("The form saved on this device can’t be read. Check again, or keep a copy and start fresh. Nothing was sent.");
      }
    }, [key]);
    // Another window's form was put in place of this one. The next send only asks for a look, so nobody sends what they never saw.
    const unseen = useRef(false);
    /** True when the saved form is still the one this window holds. Otherwise another window changed it: show it again and do nothing else. */
    const formCurrent = useCallback(() => {
        let same = false;
        try { same = localStorage.getItem(key) === lastRaw.current; } catch { /* Unreadable storage is shown by the recheck. */ }
        if (!same) { unseen.current = true; setNotice("This form changed in another window, so nothing was saved or sent. It is shown again now; check it, then go on."); recheckSavedForm(); reread(); }
        return same;
    }, [key, recheckSavedForm, reread]);
    /** True when another window recorded something after this confirmation. The saved form may then hold that window's next entry, so it is not cleared. */
    const superseded = useCallback((operationKey: string) => {
        try { const saved = readCollectionJournal(localStorage, data); return saved?.request.operationKey !== operationKey; } catch { return true; }
    }, [data]);
    useEffect(() => { let alive = true; queueMicrotask(() => { if (alive) recheckSavedForm(); }); return () => { alive = false; }; }, [recheckSavedForm]);
    useEffect(() => { const cancel = () => { repairController.current?.abort(); repairController.current = null; setRepairBusy(false); }; window.addEventListener("terroir:session-changed", cancel); return () => { cancel(); window.removeEventListener("terroir:session-changed", cancel); }; }, []);
    async function repairUnreadableForm() {
      if (!accessCurrent() || repairLocked || !unreadable || unreadableRaw.current === undefined || repairController.current) return;
      const controller = new AbortController(); repairController.current = controller; setRepairBusy(true);
      try {
        await preserveAndResetCollectionDraft(data, "form", unreadableRaw.current, JSON.stringify(draftSchema.parse(empty)), localStorage, controller.signal);
        if (controller.signal.aborted || !accessCurrent()) return;
        unreadableRaw.current = undefined; setHasUnreadableRaw(false); lastRaw.current = JSON.stringify(draftSchema.parse(empty)); setDraft(empty); setReady(true); setBlocked(false); setUnreadable(false);
        setNotice("Started a fresh form. A copy of the unreadable one is kept on this device. Nothing was sent.");
      } catch (error) { if (!controller.signal.aborted && accessCurrent()) setNotice(collectionDraftRepairFailure(error, "form")); }
      finally { if (repairController.current === controller) repairController.current = null; if (!controller.signal.aborted && accessCurrent()) setRepairBusy(false); }
    }
    useEffect(() => { const guard = (event: Event) => { if (blocked && !unreadable) {
        event.preventDefault();
        setNotice("This device can’t save your form yet. Stay on this page until it can.");
    } }; window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard); }, [blocked, unreadable]);
    function update(patch: Partial<typeof empty>) { if (!accessCurrent() || !formCurrent()) return; const next = { ...draft, ...patch }; setDraft(next); if (Object.keys(problems).length) setNotice(""); setProblems(current => Object.fromEntries(Object.entries(current).filter(([name]) => !(name in patch || name === "parent" && "locationKind" in patch)))); try {
        const raw = JSON.stringify(next);
        localStorage.setItem(key, raw);
        if (localStorage.getItem(key) !== raw)
            throw new Error();
        lastRaw.current = raw;
        setBlocked(false); setUnreadable(false); setReady(true);
    }
    catch {
        setBlocked(true);
        setNotice("This device can’t save your changes, so nothing can be sent.");
    } }
    useEffect(()=>{if(!accessCurrent()||!ready||!confirmed||draft.lastConfirmedKey===confirmed.operationKey)return;const kind=confirmed.command.kind;if(kind!=="identity"&&kind!=="location"&&kind!=="add")return;
      const patch=kind==="identity"?{producer:"",wine:"",vintage:"",volume:"750"}:kind==="location"?{locationName:"",parent:""}:{packageId:"",count:"1",addLocation:""};
      queueMicrotask(()=>{if(!accessCurrent()||!formCurrent()||superseded(confirmed.operationKey))return;const next={...draft,...patch,lastConfirmedKey:confirmed.operationKey};try{const raw=JSON.stringify(next);localStorage.setItem(key,raw);if(localStorage.getItem(key)!==raw)throw new Error();lastRaw.current=raw;setDraft(next);setNotice("Recorded. The form is ready for the next one.");}catch{setBlocked(true);setNotice("Your change is recorded, but this device can’t save the form. Fix that before the next change.");}});
    },[ready,confirmed,draft,key,accessCurrent,formCurrent,superseded]);
    async function send(step: CollectionStep, event: FormEvent) {
        event.preventDefault();
        if (!accessCurrent() || locked || blocked || !ready || repairBusy) return;
        // Another window may have recorded this form and cleared or changed it since it was read here.
        if (!formCurrent()) { unseen.current = false; return; }
        if (unseen.current) { unseen.current = false; setNotice("This form changed in another window, so nothing was sent. Check every field, then send it again."); return; }
        const checked = checkCollectionStep(step, draft, data, id => place(id).available);
        setNotice("");
        if ("problems" in checked) { focusFirstProblem.current = true; setProblems(checked.problems); return; }
        setProblems({});
        try { await submit(checked.command); }
        catch { setNotice("This couldn’t be prepared, so nothing was sent. Check what you entered, then try again."); }
    }
    const disabled = locked || blocked || !ready || repairBusy;

    const checks = (name: CheckedField) => ({ id: fieldId(name), "aria-invalid": problems[name] ? true : undefined, "aria-describedby": problems[name] ? `${fieldId(name)}-problem` : undefined });
    const problem = (name: CheckedField) => problems[name] ? <p id={`${fieldId(name)}-problem`} className="text-control text-risk-ink">{problems[name]}</p> : null;
    const field = (label: string, property: "producer" | "wine" | "vintage" | "volume" | "source" | "locationName" | "count", inputMode?: "numeric") => <div className="grid gap-xs"><label className="grid gap-xs">{label}<input {...checks(property)} className={COLLECTION_INPUT} inputMode={inputMode} value={draft[property]} disabled={disabled} onChange={e => update({ [property]: e.target.value })}/></label>{problem(property)}</div>;
    const placeOptions = data.locations.map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{placeName(l.id)}</option>);
    return <ActionIsland label="Grow your collection" hint="Add a wine, a place to keep it, or bottles you own." title="Wines, places and bottles" dirty={repairLocked || blocked && !unreadable} blockedMessage="Confirm the last change, or let this device save the form, before closing this.">
      <div className="grid gap-lg">
        <p role="status" aria-atomic="true">{notice}</p>
        {unreadable && <section className="grid gap-sm rounded-card border border-edge p-md"><PressButton disabled={repairBusy} onClick={() => { if (accessCurrent()) recheckSavedForm(true); }}>Check again</PressButton><PressButton disabled={repairLocked || repairBusy || !hasUnreadableRaw} busy={repairBusy} onClick={() => void repairUnreadableForm()}>Keep a copy and start fresh</PressButton><p className="text-control text-ink-soft">A copy is kept on this device first. Only this form starts over; recorded changes stay as they are.</p></section>}
        {blocked && !unreadable && <PressButton disabled={repairBusy} onClick={() => update({})}>Try saving again</PressButton>}
        <p className="text-caption text-ink-soft">What you’ve typed is kept on this device when you close this panel.</p>
        <p className="text-control text-ink-soft">What you type from the label stays private to this collection. This preview keeps sample records on this computer only.</p>
        <div className="grid gap-xs"><label className="flex min-h-11 items-start gap-sm"><input type="checkbox" {...checks("consent")} checked={draft.consent} disabled={disabled} onChange={e => update({ consent: e.target.checked })}/><span>I agree to store these wines and bottles in this private collection.</span></label>{problem("consent")}</div>
        {field("Original source or label reference", "source")}
        <form noValidate onSubmit={event => void send("identity", event)}><fieldset className="grid gap-sm">
          <legend className="font-serif text-subheading">1. Check the wine</legend>
          {field("Producer", "producer")}{field("Wine", "wine")}{field("Vintage (year or NV, empty if unknown)", "vintage")}{field("Bottle size in ml", "volume", "numeric")}
          <PressButton type="submit" disabled={disabled}>Save this wine</PressButton>
        </fieldset></form>
        <form noValidate onSubmit={event => void send("location", event)}><fieldset className="grid gap-sm">
          <legend className="font-serif text-subheading">2. Add a place</legend>
          {field("Place name", "locationName")}
          <label>Place type<SelectField className={COLLECTION_INPUT} value={draft.locationKind} disabled={disabled} onChange={e => update({ locationKind: e.target.value as typeof draft.locationKind })}><option value="personal_cellar">Cellar</option><option value="room">Room</option><option value="bin">Bin</option></SelectField></label>
          {draft.locationKind !== "personal_cellar" && <div className="grid gap-xs"><label>Inside<SelectField {...checks("parent")} className={COLLECTION_INPUT} value={draft.parent} disabled={disabled} onChange={e => update({ parent: e.target.value })}><option value="">Choose the place it is in</option>{placeOptions}</SelectField></label>{problem("parent")}</div>}
          <PressButton type="submit" disabled={disabled}>Add this place</PressButton>
        </fieldset></form>
        <form noValidate onSubmit={event => void send("add", event)}><fieldset className="grid gap-sm">
          <legend className="font-serif text-subheading">3. Add bottles you have</legend>
          <div className="grid gap-xs"><label>Wine<SelectField {...checks("packageId")} className={COLLECTION_INPUT} value={draft.packageId} disabled={disabled} onChange={e => update({ packageId: e.target.value })}><option value="">Choose a saved wine</option>{data.identities.map(i => <option key={i.package_id} value={i.package_id}>{wineName(i.package_id)}</option>)}</SelectField></label>{problem("packageId")}</div>
          {field("Whole bottles (1–100)", "count", "numeric")}
          <div className="grid gap-xs"><label>Where the bottles are<SelectField {...checks("addLocation")} className={COLLECTION_INPUT} value={draft.addLocation} disabled={disabled} onChange={e => update({ addLocation: e.target.value })}><option value="">Choose a place</option>{placeOptions}</SelectField></label>{problem("addLocation")}</div>
          <PressButton type="submit" disabled={disabled}>Add these bottles</PressButton>
        </fieldset></form>
        <PressButton disabled={locked || !ready} onClick={() => update(empty)}>Clear edited form</PressButton>
      </div>
    </ActionIsland>;
}
