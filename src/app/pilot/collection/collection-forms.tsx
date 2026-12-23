"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { SelectField } from "@/components/terroir-ui/select-field";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CollectionCommand, CollectionWorkspace, CollectionRequest } from "@/domains/pilot/collection/contract";
import { resolveCollectionPlaces } from "./inventory-export";
import { choiceNames, vintageWords } from "./choice-names";
import { CHECKED_FIELDS, checkCollectionStep, type CheckedField, type CollectionStep, type FieldProblems } from "./collection-form-check";
import { blankForm, sameValues, type CollectionForm } from "./collection-draft";
import { FormVersions } from "./form-versions";
import { KEPT, useCollectionDraft } from "./use-collection-draft";
export const COLLECTION_INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
export function CollectionForms({ data, locked, repairLocked = locked, submit, confirmed, rejected }: {
    data: CollectionWorkspace;
    locked: boolean;
    repairLocked?: boolean;
    /** Sends one entry, under the entry’s own id. */ submit: (command: CollectionCommand, entryId: string) => Promise<void>;
    confirmed: CollectionRequest|null;
    rejected: CollectionRequest|null;
}) {
    const accessCurrent = useWorkspaceAccess();
    const place = resolveCollectionPlaces(data);
    const placeName = useMemo(() => { const resolve = resolveCollectionPlaces(data); return choiceNames(data.locations.map(l => ({ id: l.id, name: resolve(l.id).label }))); }, [data]);
    const wineName = useMemo(() => choiceNames(data.identities.map(i => ({ id: i.package_id, name: `${i.producer_name} · ${i.wine_name} · ${vintageWords(i)} · ${i.volume_ml} ml` }))), [data]);
    const { draft, notice, setNotice, ready, blocked, dirty, unreadable, hasUnreadableRaw, other, repairBusy, save, choose, recheck, repair } = useCollectionDraft({ data, confirmed, rejected, repairLocked, accessCurrent });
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
    }, [problems, formId, setNotice]);
    function update(patch: Partial<CollectionForm>) {
        if (!accessCurrent()) return;
        if (Object.keys(problems).length) setNotice("");
        setProblems(current => Object.fromEntries(Object.entries(current).filter(([name]) => !(name in patch || name === "parent" && "locationKind" in patch))));
        const result = save(patch);
        if (result.state !== "saved") return;
        if (result.kept) setNotice(KEPT); else if (result.cleared) setNotice("What was entered here is recorded already, so it was cleared. What you typed now is kept.");
        else if (blocked) setNotice("The form is saved on this device again.");
    }
    async function send(step: CollectionStep, event: FormEvent) {
        event.preventDefault();
        if (!accessCurrent() || locked || blocked || !ready || repairBusy) return;
        const checked = checkCollectionStep(step, draft, data, id => place(id).available);
        setNotice("");
        if ("problems" in checked) { focusFirstProblem.current = true; setProblems(checked.problems); return; }
        setProblems({});
        // The entry must be saved under its id before it leaves, and must still be what is on screen.
        const kept = save();
        if (kept.state !== "saved") return;
        if (kept.kept || !sameValues(kept.form, draft)) { setNotice("This form was changed in another window, and that version is shown. Nothing was sent. Check it, then try again."); return; }
        try { await submit(checked.command, kept.form.entries[step]); }
        catch { setNotice("This couldn’t be prepared, so nothing was sent. Check what you entered, then try again."); }
    }
    const disabled = locked || blocked || !ready || repairBusy;

    const checks = (name: CheckedField) => ({ id: fieldId(name), "aria-invalid": problems[name] ? true : undefined, "aria-describedby": problems[name] ? `${fieldId(name)}-problem` : undefined });
    const problem = (name: CheckedField) => problems[name] ? <p id={`${fieldId(name)}-problem`} className="text-control text-risk-ink">{problems[name]}</p> : null;
    const field = (label: string, property: "producer" | "wine" | "vintage" | "volume" | "source" | "locationName" | "count", inputMode?: "numeric") => <div className="grid gap-xs"><label className="grid gap-xs">{label}<input {...checks(property)} className={COLLECTION_INPUT} inputMode={inputMode} value={draft[property]} disabled={disabled} onChange={e => update({ [property]: e.target.value })}/></label>{problem(property)}</div>;
    const placeOptions = data.locations.map(l => <option key={l.id} value={l.id} disabled={!place(l.id).available}>{placeName(l.id)}</option>);
    return <ActionIsland label="Grow your collection" hint="Add a wine, a place to keep it, or bottles you own." title="Wines, places and bottles" dirty={repairLocked || dirty} blockedMessage={other ? "Choose which version of the form to keep before closing this." : unreadable && dirty ? "What you typed isn’t saved. Check the form again, or keep a copy and start fresh, before closing this." : "Confirm the last change, or let this device save the form, before closing this."}>
      <div className="grid gap-lg">
        <p role="status" aria-atomic="true">{notice}</p>
        {unreadable && <section className="grid gap-sm rounded-card border border-edge p-md"><PressButton disabled={repairBusy} onClick={recheck}>Check again</PressButton><PressButton disabled={repairLocked || repairBusy || !hasUnreadableRaw} busy={repairBusy} onClick={() => void repair()}>Keep a copy and start fresh</PressButton><p className="text-control text-ink-soft">A copy is kept on this device first. Only this form starts over; recorded changes stay as they are.</p></section>}
        {other && <FormVersions mine={draft} other={other} wineName={wineName} placeName={placeName} choose={choose}/>}
        {blocked && !unreadable && !other && <PressButton disabled={repairBusy} onClick={() => update({})}>Try saving again</PressButton>}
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
          <label>Place type<SelectField className={COLLECTION_INPUT} value={draft.locationKind} disabled={disabled} onChange={e => update({ locationKind: e.target.value as CollectionForm["locationKind"] })}><option value="personal_cellar">Cellar</option><option value="room">Room</option><option value="bin">Bin</option></SelectField></label>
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
        <PressButton disabled={locked || !ready || !!other} onClick={() => update(blankForm())}>Clear edited form</PressButton>
      </div>
    </ActionIsland>;
}
