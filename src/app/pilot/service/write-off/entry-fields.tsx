"use client";

import type { ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottleForm } from "@/domains/custody/service-form";
import { COMP_REASONS, WRITE_OFF_REASONS } from "@/domains/custody/write-off";
import styles from "../pilot-flow.module.css";
import { COMP_WORD, WRITE_OFF_WORD } from "./write-off-words";

type Fields = { draft: BottleForm | undefined; locked: boolean; inputClass: string; onChange: (patch: Partial<BottleForm>) => void };

function Choice({ chosen, locked, onChoose, children }: { chosen: boolean; locked: boolean; onChoose: () => void; children: ReactNode }) {
  return <PressButton aria-pressed={chosen} className={chosen ? styles.selectedButton : ""} disabled={locked} onClick={onChoose}>{children}</PressButton>;
}
function Note({ required, value, locked, inputClass, onChange }: { required: boolean; value: string; locked: boolean; inputClass: string; onChange: (value: string) => void }) {
  return <label className="block text-control">{required ? "What happened? (needed for “Other”)" : "Note (optional)"}
    <input className={`${inputClass} mt-xs`} maxLength={500} required={required} disabled={locked} value={value} onChange={event => onChange(event.target.value)} /></label>;
}

/** The reason first. The confirm button only shows once one is chosen. */
export function WriteOffFields({ draft, remainingMl, open, locked, inputClass, onChange }: Fields & { remainingMl: number; open: boolean }) {
  const reason = draft?.writeOffReason;
  return <div className="space-y-md">
    <div role="group" aria-label="What’s wrong with it" className="space-y-sm">
      <p className="text-control">What’s wrong with it?</p>
      <div className="flex flex-wrap gap-sm">{WRITE_OFF_REASONS.map(value =>
        <Choice key={value} chosen={reason === value} locked={locked} onChoose={() => onChange({ writeOffReason: value })}>{WRITE_OFF_WORD[value]}</Choice>)}</div>
    </div>
    {reason ? <Note required={reason === "other"} value={draft?.reason ?? ""} locked={locked} inputClass={inputClass} onChange={value => onChange({ reason: value })} /> : null}
    <p className="text-control text-ink-soft">All {remainingMl} ml comes out of stock and the bottle is finished.{open ? " If only some of it was lost, choose Waste instead." : ""}</p>
  </div>;
}

/** Part of the pour, so one confirm covers both. The key is made here, before anything is sent. */
export function CompFields({ draft, locked, inputClass, onChange }: Fields) {
  const comp = draft?.comp;
  return <div className="space-y-md">
    <div role="group" aria-label="On the house" className="space-y-sm">
      <p className="text-control">On the house?</p>
      <div className="flex flex-wrap gap-sm"><Choice chosen={!comp} locked={locked} onChoose={() => onChange({ comp: undefined })}>No</Choice>
        {COMP_REASONS.map(value => <Choice key={value} chosen={comp?.reason === value} locked={locked}
          onChoose={() => onChange({ comp: { operationKey: comp?.operationKey ?? crypto.randomUUID(), reason: value, note: comp?.note ?? "" } })}>{COMP_WORD[value]}</Choice>)}</div>
    </div>
    {comp ? <Note required={comp.reason === "other"} value={comp.note} locked={locked} inputClass={inputClass} onChange={note => onChange({ comp: { ...comp, note } })} /> : null}
  </div>;
}
