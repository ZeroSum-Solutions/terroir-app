"use client";

import { useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { wineLineSchema, type WineLine } from "@/domains/setup/onboarding-contract";
import { DEFAULT_VOLUME_ML, parseVintage, parseVolume } from "@/domains/setup/wine-csv";
import { INPUT } from "./setup-api";

const EMPTY = { producer: "", wine: "", vintage: "", size: "750 ml" };

/** One wine typed by hand. It goes to the review list below, not straight to the server. */
export function WineLineForm({ disabled, onAdd }: { disabled: boolean; onAdd: (line: WineLine, assumedSize: boolean) => void }) {
  const [fields, setFields] = useState(EMPTY);
  const [problem, setProblem] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const vintage = parseVintage(fields.vintage);
    if (!vintage) { setProblem("Use a year such as 2019, NV for non-vintage, or leave the vintage blank if you don't know it."); return; }
    const volume = parseVolume(fields.size);
    if (volume === "invalid") { setProblem("Use a bottle size such as 750 ml or 1.5 L."); return; }
    const line = wineLineSchema.safeParse({ producer: fields.producer, wine: fields.wine, ...vintage, volumeMl: volume ?? DEFAULT_VOLUME_ML });
    if (!line.success) { setProblem("Give the producer and the wine a name."); return; }
    onAdd(line.data, volume === null);
    setFields(EMPTY);
    setProblem(null);
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-sm sm:grid-cols-2">
      <label className="block text-control">Producer<input className={INPUT} value={fields.producer} maxLength={200} disabled={disabled} onChange={(event) => setFields({ ...fields, producer: event.target.value })} /></label>
      <label className="block text-control">Wine<input className={INPUT} value={fields.wine} maxLength={200} disabled={disabled} onChange={(event) => setFields({ ...fields, wine: event.target.value })} /></label>
      <label className="block text-control">Vintage<span className="block text-caption text-ink-soft">A year, NV, or blank if not known</span>
        <input className={INPUT} value={fields.vintage} inputMode="numeric" maxLength={20} disabled={disabled} onChange={(event) => setFields({ ...fields, vintage: event.target.value })} />
      </label>
      <label className="block text-control">Bottle size<span className="block text-caption text-ink-soft">Such as 750 ml, 375 ml or 1.5 L</span>
        <input className={INPUT} value={fields.size} maxLength={20} disabled={disabled} onChange={(event) => setFields({ ...fields, size: event.target.value })} />
      </label>
      {problem ? <p role="alert" className="text-control text-risk-ink sm:col-span-2">{problem}</p> : null}
      <div className="sm:col-span-2"><PressButton type="submit" disabled={disabled}>Add to the review list</PressButton></div>
    </form>
  );
}
