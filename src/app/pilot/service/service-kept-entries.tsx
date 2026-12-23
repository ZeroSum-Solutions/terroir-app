"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { formContradiction, serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { entryAwaiting, entryMarkStage, entryMarked, entryRecorded, type Sent } from "./write-off/entry-state";
import { WRITE_OFF_WORD } from "./losses/reason-words";
import { markWords } from "./write-off/write-off-words";

/** More than a choice of action has been filled in, so replacing the entry would lose something a person entered. */
export function entryHasDetails(entry: BottleForm): boolean {
  return serviceFormMeaningful({ ...entry, action: "" });
}

const quoted = (words: string) => words.trim() ? `: ${words.trim()}` : "";
export function entryWords(entry: BottleForm): string {
  const { action, amount, reason, comp, writeOffReason } = entry;
  const said = action === "pour" || action === "waste" ? `${action === "pour" ? "Pour" : "Waste"}, ${amount ? `${amount} ml` : "no amount yet"}${action === "waste" ? quoted(reason) : ""}`
    : action === "write_off" ? `Broken or bad, ${writeOffReason ? WRITE_OFF_WORD[writeOffReason].toLowerCase() : "no reason yet"}${quoted(reason)}`
    : action === "sell_bottle" ? "Sold the whole bottle"
    : action === "open" ? "Open bottle" : action === "close" ? "Close empty bottle" : action === "undo" ? "Undo last" : "Unfinished entry";
  return `${said}${comp ? `, on the house (${markWords(comp)})` : ""}${action !== "write_off" && writeOffReason ? `, broken or bad (${WRITE_OFF_WORD[writeOffReason].toLowerCase()})` : ""}`;
}

/** Entries with no bottle card to finish or cancel them on: every one without Service access, otherwise those
    whose bottle is finished or not listed. This is the only place they can be seen and removed. */
export function ServiceKeptEntries({ forms, selectedId, denied, sent, bottles, refText, disabled, onRemove }: {
  forms: ServiceForm["forms"]; selectedId: string | null; denied: boolean; sent: Sent;
  bottles: LocatedBottle[]; refText: (id: string) => string; disabled: boolean; onRemove: (bottleId: string) => void;
}) {
  /** A recorded pour still to be marked has its own place on the page, with its own two choices. Removing this copy would decide nothing. */
  const unfinishedMark = (form: BottleForm) => ["unsent", "waiting", "refused"].includes(entryMarkStage(form, sent) ?? "");
  const rowOf = (id: string) => bottles.find(row => row.bottle.bottleId === id);
  const onCard = (id: string) => { const row = rowOf(id); return !denied && !!row && (id === selectedId || row.bottle.status !== "closed"); };
  const kept = Object.entries(forms).filter(([id, form]) => serviceFormMeaningful(form) && !onCard(id) && !unfinishedMark(form));
  if (!kept.length) return null;
  const state = (form: BottleForm) => formContradiction(form) ? "says two things, so it can’t be recorded" : entryMarked(form, sent) ? "recorded, on the house"
    : entryRecorded(form, sent) ? "recorded" : entryAwaiting(form, sent) ? "waiting for confirmation" : "not recorded";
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
