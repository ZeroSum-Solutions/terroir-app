"use client";

import { useEffect, useRef, useState } from "react";
import { ActionDialog } from "@/components/action-dialog";
import { PressButton } from "@/components/terroir-ui/press-button";
import { sameWine } from "@/domains/pilot/list/answers";
import { LIST_REFUSALS, wineWords, type ReplaceTarget } from "@/domains/pilot/list/contract";
import { wineLineSchema, type WineLine } from "@/domains/setup/onboarding-contract";
import { describeVintage, describeVolume, parseVintage, parseVolume } from "@/domains/setup/wine-csv";
import { CARD, INPUT, useAnswerGuard, useLeaveGuard } from "../setup/setup-api";
import { accessLost, findTarget } from "./list-api";
import { STOCK_WORDS, useListChange, type ChangeProps } from "./list-changes";

const TARGET_WORDS: Record<ReplaceTarget["state"], string> = {
  new: "", listed: "The corrected wine is already on the list, so only that one stays.", removed: "The corrected wine was removed from this list earlier. It is put back, with its own last prices.",
};

/** Starts from the wine as it is, so only the mistake needs typing. */
export function ReplaceForm(props: ChangeProps) {
  const { row, asked } = props;
  const [start] = useState({ producer: row.producer, wine: row.wine, vintage: row.vintageKind === "unknown" ? "" : describeVintage({ vintageKind: row.vintageKind, vintageYear: row.vintageYear ?? undefined }), size: describeVolume(row.volumeMl) });
  const [fields, setFields] = useState(start);
  const [problem, setProblem] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [checked, setChecked] = useState<{ wine: WineLine; target: ReplaceTarget } | null>(null);
  const change = useListChange(props);
  const answerGuard = useAnswerGuard();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useLeaveGuard(change.busy || (Object.keys(start) as (keyof typeof start)[]).some((name) => fields[name] !== start[name]));

  async function check() {
    const vintage = parseVintage(fields.vintage), volume = parseVolume(fields.size);
    if (!vintage) return setProblem("Use a year such as 2019, NV for non-vintage, or leave the vintage blank if you don't know it.");
    if (volume === "invalid" || volume === null) return setProblem("Use a bottle size such as 750 ml or 1.5 L.");
    const line = wineLineSchema.safeParse({ producer: fields.producer, wine: fields.wine, ...vintage, volumeMl: volume });
    if (!line.success) return setProblem("Give the producer and the wine a name.");
    if (sameWine(line.data, row)) return setProblem(LIST_REFUSALS.LIST_SAME_WINE.message);
    setProblem(null);
    change.clear();
    const current = answerGuard();
    setLooking(true);
    const target = await findTarget(asked, line.data);
    if (!current()) return;
    setLooking(false);
    if (target.ok) return setChecked({ wine: line.data, target: target.data });
    if (accessLost(target)) return props.onRefused(target);
    setProblem(target.message);
  }
  const box = (name: keyof typeof fields, label: string, hint?: string) => (
    <label className="block text-control">{label}{hint ? <span className="block text-caption text-ink-soft">{hint}</span> : null}
      <input className={INPUT} disabled={looking} value={fields[name]} maxLength={name === "vintage" || name === "size" ? 20 : 200} onChange={(event) => setFields({ ...fields, [name]: event.target.value })} />
    </label>
  );
  const newWords = checked ? wineWords({ ...checked.wine, vintageYear: checked.wine.vintageYear ?? null }) : "";
  return (
    <section className={CARD} aria-labelledby="replace-title">
      <h2 id="replace-title" ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">Correct a wine</h2>
      <p className="mt-xs text-control text-ink-soft break-words">Now on the list: {wineWords(row)}. The corrected wine takes its place.</p>
      <form className="mt-md grid gap-sm sm:grid-cols-2" noValidate onSubmit={(event) => { event.preventDefault(); if (!looking) void check(); }}>
        {box("producer", "Producer")}{box("wine", "Wine")}{box("vintage", "Vintage", "A year, NV, or blank if not known")}{box("size", "Bottle size", "Such as 750 ml, 375 ml or 1.5 L")}
        {problem ? <p role="alert" className="text-control text-risk-ink sm:col-span-2">{problem}</p> : null}
        <div className="flex flex-wrap gap-sm sm:col-span-2"><PressButton type="submit" tone="primary" busy={looking}>{looking ? "Checking…" : "Check the correction"}</PressButton><PressButton onClick={props.onClose}>Cancel</PressButton></div>
      </form>
      {checked ? (
        <ActionDialog open tone="neutral" title="Replace this wine?" description={`${STOCK_WORDS} New deliveries use the corrected wine.`} confirmLabel={change.busy ? "Replacing…" : "Replace"}
          busy={change.busy} onClose={() => setChecked(null)} onConfirm={() => void change.send({ action: "replace", approvalId: row.approvalId, ...checked }, `Replace ${wineWords(row)} with ${newWords}.`, (refusal) => {
            if (refusal.code !== "LIST_TARGET_CHANGED") return false;
            setChecked(null);
            setProblem(refusal.message);
            return true;
          })}>
          <p className="text-control break-words">Old: {wineWords(row)}<span className="block font-semibold">New: {newWords}</span></p>
          {TARGET_WORDS[checked.target.state] ? <p className="mt-sm text-control">{TARGET_WORDS[checked.target.state]}</p> : null}
          {change.message ? <p role="alert" className="mt-sm text-control text-risk-ink">{change.message}</p> : null}
        </ActionDialog>
      ) : null}
    </section>
  );
}
