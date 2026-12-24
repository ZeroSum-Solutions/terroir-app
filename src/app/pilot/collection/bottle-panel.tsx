"use client";
import type { ReactNode } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { COLLECTION_INPUT } from "./collection-forms";

export type PhotoKind = "exact_bottle" | "label" | "representative";
export type BottleDraft = { destination: string; photoKind: PhotoKind; photoRights: boolean; photoTime: string };

/** What can be done with one bottle: move it while it is sealed, or keep a photo of it. It lives in that bottle's row, which names the bottle. */
export function BottlePanel({ bottle, defaultOpen, onOpenChange, pending, locked, photoHeld, changed, placeName, places, draft, onDraft, onChecked, onMove, file, fileKey, onFile, onSavePhoto }: {
  bottle: CollectionWorkspace["bottles"][number]; defaultOpen: boolean; onOpenChange: (open: boolean) => void; pending: boolean; locked: boolean; changed: boolean;
  /** True while a photo is being checked or sent. After that it can always be put down: what was sent is kept apart from it. */
  photoHeld: boolean; placeName: string;
  places: { id: string; name: string; available: boolean }[]; draft: BottleDraft; onDraft: (patch: Partial<BottleDraft>) => void; onChecked: () => void; onMove: () => void;
  file: File | undefined; fileKey: number; onFile: (file: File | undefined) => void; onSavePhoto: () => void;
}) {
  const sealed = bottle.status === "sealed";
  return (
    <ActionIsland defaultOpen={defaultOpen} onOpenChange={onOpenChange} label={`Bottle details · ${bottle.identity.wine_name}`} title={sealed ? "Move or photograph this bottle" : "Photograph this bottle"} dirty={pending} blockedMessage="Confirm the last change before closing this.">
      <div className="grid gap-md">
        <p className="text-control">Now in {placeName}</p>
        {changed && <div className="grid justify-items-start gap-sm rounded-card bg-risk-wash p-md">
          <p id="bottle-changed" className="text-control text-risk-ink">This bottle changed. Check where it is now, then try again.</p>
          <PressButton disabled={locked} onClick={onChecked}>I’ve checked where it is</PressButton>
        </div>}
        {sealed ? <>
          <Field label="Move this sealed bottle to"><SelectField className={COLLECTION_INPUT} value={draft.destination} disabled={locked || changed} aria-describedby={changed ? "bottle-changed" : undefined} onChange={(event) => onDraft({ destination: event.target.value })}>
            <option value="">Choose a place</option>
            {places.filter((place) => place.id !== bottle.locationId).map((place) => <option key={place.id} value={place.id} disabled={!place.available}>{place.name}</option>)}
          </SelectField></Field>
          <PressButton disabled={locked || changed || !draft.destination} onClick={onMove}>Record the move</PressButton>
        </> : <p className="text-control">Only sealed bottles can be moved.</p>}
        <Field label="Your image"><input key={fileKey} type="file" accept="image/png,image/jpeg,image/webp" disabled={locked} className={COLLECTION_INPUT} onChange={(event) => onFile(event.target.files?.[0])} /></Field>
        {file && <div className="flex flex-wrap items-center gap-sm text-control"><span className="min-w-0 break-all">Not saved yet: {file.name}</span><PressButton disabled={photoHeld} onClick={() => onFile(undefined)}>Remove photo</PressButton></div>}
        <Field label="What the photo shows"><SelectField className={COLLECTION_INPUT} value={draft.photoKind} disabled={locked} onChange={(event) => onDraft({ photoKind: event.target.value as PhotoKind })}>
          <option value="exact_bottle">This exact bottle</option><option value="label">Its label</option><option value="representative">Representative image</option>
        </SelectField></Field>
        <Field label="When the photo was taken"><input type="datetime-local" className={COLLECTION_INPUT} value={draft.photoTime} disabled={locked} onChange={(event) => onDraft({ photoTime: event.target.value })} /></Field>
        <label className="flex min-h-11 gap-sm"><input type="checkbox" checked={draft.photoRights} disabled={locked} onChange={(event) => onDraft({ photoRights: event.target.checked })} />I created this still image (up to 10 MB and 16 megapixels) and consent to its private storage.</label>
        <PressButton disabled={locked || !file || !draft.photoRights || !draft.photoTime} onClick={onSavePhoto}>Save photo</PressButton>
      </div>
    </ActionIsland>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label>{label}{children}</label>;
}
