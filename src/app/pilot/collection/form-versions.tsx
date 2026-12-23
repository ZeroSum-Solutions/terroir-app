"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { FORM_FIELDS, type CollectionForm } from "./collection-draft";

const LABELS: Record<(typeof FORM_FIELDS)[number], string> = { producer: "Producer", wine: "Wine", vintage: "Vintage", volume: "Bottle size in ml", source: "Original source or label reference", consent: "Agreement to store", locationName: "Place name", parent: "Inside", locationKind: "Place type", packageId: "Wine to add", count: "Whole bottles", addLocation: "Where the bottles are" };
const KINDS = { personal_cellar: "Cellar", room: "Room", bin: "Bin" };

/** Two windows changed the same form. Shows what differs and lets the person choose. Nothing is saved until they do. */
export function FormVersions({ mine, other, wineName, placeName, choose }: {
  mine: CollectionForm; other: CollectionForm; wineName: (id: string) => string; placeName: (id: string) => string; choose: (version: "mine" | "other") => void;
}) {
  const say = (form: CollectionForm, name: (typeof FORM_FIELDS)[number]) => {
    if (name === "consent") return form.consent ? "Agreed" : "Not agreed";
    if (name === "locationKind") return KINDS[form.locationKind];
    const value = form[name];
    if (!value) return "Empty";
    return name === "packageId" ? wineName(value) || "A wine that isn’t listed" : name === "parent" || name === "addLocation" ? placeName(value) || "A place that isn’t listed" : value;
  };
  return <section aria-label="Two versions of this form" className="grid gap-sm rounded-card border border-edge p-md">
    <dl className="grid gap-sm">{FORM_FIELDS.filter(name => mine[name] !== other[name]).map(name => <div key={name}>
      <dt className="text-control text-ink-soft">{LABELS[name]}</dt>
      <dd className="break-words">This window: {say(mine, name)}</dd><dd className="break-words">Other window: {say(other, name)}</dd>
    </div>)}</dl>
    <PressButton onClick={() => choose("mine")}>Keep what’s in this window</PressButton>
    <PressButton onClick={() => choose("other")}>Use the other window’s version</PressButton>
  </section>;
}
