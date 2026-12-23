"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { wineLineSchema, type WineLine } from "@/domains/setup/onboarding-contract";
import { DEFAULT_VOLUME_ML, parseVintage, parseVolume } from "@/domains/setup/wine-csv";
import { INPUT, useHeldReason, useLeaveGuard, useUnfinished } from "./setup-api";

export type WineLineFields = { producer: string; wine: string; vintage: string; size: string };
const EMPTY: WineLineFields = { producer: "", wine: "", vintage: "", size: "750 ml" };
const NOT_ADDED = "This wine isn't on the review list yet. Add it, or clear its boxes, then leave.";

type Props = {
  disabled: boolean; onAdd: (line: WineLine, assumedSize: boolean) => void;
  /** Told whether an unfinished wine is holding the page. */
  onTyping?: (typing: boolean) => void;
  /**
   * For a wine that goes straight to the server: the form starts from `initial`, keeps what was typed after it is
   * sent, and takes neither a blank vintage nor a blank size, so the person always states both.
   */
  stated?: { initial: WineLineFields; onChange: (fields: WineLineFields) => void; submitLabel: string };
};

/** One wine typed by hand. In Set up it goes to the review list below, not straight to the server. */
export function WineLineForm({ disabled, onAdd, onTyping, stated }: Props) {
  const [fields, setFields] = useState(stated?.initial ?? EMPTY);
  const [problem, setProblem] = useState<string | null>(null);

  // These boxes aren't kept in this tab, so leaving would lose them. A blank size is read as the usual one.
  const { reason, show } = useHeldReason();
  const typed = [fields.producer, fields.wine, fields.vintage].some((value) => value.trim() !== "") || !["", EMPTY.size].includes(fields.size.trim());
  const holding = !stated && !disabled && typed;
  useEffect(() => { onTyping?.(holding); }, [holding, onTyping]);
  useUnfinished(!stated && typed, holding);
  useLeaveGuard(holding, () => { setProblem(NOT_ADDED); show(); return true; });

  function change(next: WineLineFields) { setFields(next); setProblem((shown) => shown === NOT_ADDED ? null : shown); stated?.onChange(next); }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (stated && fields.vintage.trim() === "") { setProblem("Give the vintage: a year such as 2019, NV for non-vintage, or unknown if the bottle doesn't say."); return; }
    const vintage = parseVintage(fields.vintage);
    if (!vintage) { setProblem(stated ? "Use a year such as 2019, NV for non-vintage, or unknown." : "Use a year such as 2019, NV for non-vintage, or leave the vintage blank if you don't know it."); return; }
    const volume = parseVolume(fields.size);
    if (stated && volume === null) { setProblem("Give the bottle size, such as 750 ml or 1.5 L."); return; }
    if (volume === "invalid") { setProblem("Use a bottle size such as 750 ml or 1.5 L."); return; }
    const line = wineLineSchema.safeParse({ producer: fields.producer, wine: fields.wine, ...vintage, volumeMl: volume ?? DEFAULT_VOLUME_ML });
    if (!line.success) { setProblem("Give the producer and the wine a name."); return; }
    onAdd(line.data, volume === null);
    if (!stated) setFields(EMPTY);
    setProblem(null);
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-sm sm:grid-cols-2">
      <label className="block text-control">Producer<input className={INPUT} value={fields.producer} maxLength={200} disabled={disabled} onChange={(event) => change({ ...fields, producer: event.target.value })} /></label>
      <label className="block text-control">Wine<input className={INPUT} value={fields.wine} maxLength={200} disabled={disabled} onChange={(event) => change({ ...fields, wine: event.target.value })} /></label>
      <label className="block text-control">Vintage<span className="block text-caption text-ink-soft">{stated ? "A year, NV, or unknown" : "A year, NV, or blank if not known"}</span>
        <input className={INPUT} value={fields.vintage} maxLength={20} disabled={disabled} onChange={(event) => change({ ...fields, vintage: event.target.value })} />
      </label>
      <label className="block text-control">Bottle size<span className="block text-caption text-ink-soft">Such as 750 ml, 375 ml or 1.5 L</span>
        <input className={INPUT} value={fields.size} maxLength={20} disabled={disabled} onChange={(event) => change({ ...fields, size: event.target.value })} />
      </label>
      {problem ? <p ref={reason} role="alert" className="text-control text-risk-ink sm:col-span-2">{problem}</p> : null}
      <div className="sm:col-span-2"><PressButton type="submit" disabled={disabled}>{stated?.submitLabel ?? "Add to the review list"}</PressButton></div>
    </form>
  );
}
