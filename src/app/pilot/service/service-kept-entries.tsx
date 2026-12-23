"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { bottleCommand, compStage, entryMatchesCommand, entryRecorded } from "./write-off/entry-state";
import { COMP_STATE, WRITE_OFF_WORD } from "./write-off/write-off-words";

/** More than a choice of action has been filled in, so replacing the entry would lose something a person entered. */
export function entryHasDetails(entry: BottleForm): boolean {
  return serviceFormMeaningful({ ...entry, action: "" });
}

export function entryWords({ action, amount, comp, writeOffReason }: BottleForm): string {
  if (action === "pour" || action === "waste") return `${action === "pour" ? "Pour" : "Waste"}, ${amount ? `${amount} ml` : "no amount yet"}${comp ? ", on the house" : ""}`;
  if (action === "write_off") return `Broken or bad, ${writeOffReason ? WRITE_OFF_WORD[writeOffReason].toLowerCase() : "no reason yet"}`;
  if (action === "sell_bottle") return "Sold the whole bottle";
  return action === "open" ? "Open bottle" : action === "close" ? "Close empty bottle" : action === "undo" ? "Undo last" : "Unfinished entry";
}

/** Entries with no bottle card to finish or cancel them on: every one without Service access, otherwise those
    whose bottle is finished or not listed. This is the only place they can be seen and removed. */
export function ServiceKeptEntries({ forms, selectedId, denied, journal, bottles, refText, disabled, onRemove }: {
  forms: ServiceForm["forms"]; selectedId: string | null; denied: boolean; journal: PhysicalJournal | null;
  bottles: LocatedBottle[]; refText: (id: string) => string; disabled: boolean; onRemove: (bottleId: string) => void;
}) {
  const rowOf = (id: string) => bottles.find(row => row.bottle.bottleId === id);
  const onCard = (id: string) => { const row = rowOf(id); return !denied && !!row && (id === selectedId || row.bottle.status !== "closed"); };
  const kept = Object.entries(forms).filter(([id, form]) => serviceFormMeaningful(form) && !onCard(id));
  if (!kept.length) return null;
  const state = (form: BottleForm) => {
    const stage = compStage(form, journal);
    if (stage && stage !== "with-pour") return COMP_STATE[stage];
    return entryRecorded(form, journal) ? "recorded" : (journal?.status === "prepared" || journal?.status === "uncertain") && entryMatchesCommand(form, bottleCommand(journal)) ? "waiting for confirmation" : "not recorded";
  };
  return <section aria-label="Entries kept on this device" className="rounded-card border border-rule bg-surface shadow-card p-md">
    <h3 className="font-serif text-subheading">Entries kept on this device</h3>
    <p className="mt-xs text-control text-ink-soft">{denied ? "These were started before Service access changed." : "These bottles are finished or not listed here right now, so nothing more can be recorded on them now."} Removing one only clears it from this device. It doesn’t change stock.</p>
    <ul className="mt-sm space-y-sm">{kept.map(([id, form]) => {
      const name = `${rowOf(id)?.identity.wineName ?? "Bottle not listed right now"}, bottle ${refText(id)}`;
      return <li key={id} className="flex flex-wrap items-center justify-between gap-sm">
        <p className="text-control"><span className="font-medium">{name}</span><span className="block text-ink-soft">{entryWords(form)} · {state(form)}</span></p>
        <PressButton aria-label={`Remove entry: ${name}`} disabled={disabled} onClick={() => onRemove(id)}>Remove entry</PressButton>
      </li>;
    })}</ul>
  </section>;
}
