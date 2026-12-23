"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { goneCommand, isDisposal, type SentCommand } from "./service-disposal";

/** The confirmed command says exactly what this entry says. An entry edited after it was sent is a different one. */
export function entryMatchesCommand(draft: BottleForm, command: SentCommand | null): boolean {
  if (!command || isDisposal(command) || command.bottleId !== draft.bottle.bottleId || command.expectedVersion !== draft.bottle.stateVersion || command.kind !== draft.action) return false;
  if (command.kind === "open") return command.preservationMethod === draft.preservationMethod;
  if (command.kind === "pour") return command.amountMl === Number(draft.amount);
  if (command.kind === "waste") return command.amountMl === Number(draft.amount) && command.reason === draft.reason.trim();
  return true;
}

/** Nothing is left to do with this entry: it is what was sent, or the bottle it was for was written off or sold whole since. */
export function entrySettledBy(draft: BottleForm, command: SentCommand | null): boolean {
  const gone = goneCommand(command, draft.bottle.bottleId);
  return entryMatchesCommand(draft, command) || !!gone && draft.bottle.stateVersion <= gone.expectedVersion;
}

/** More than a choice of action has been filled in, so replacing the entry would lose something a person entered. */
export function entryHasDetails(entry: BottleForm): boolean {
  return serviceFormMeaningful({ ...entry, action: "" });
}

export function entryWords({ action, amount }: BottleForm): string {
  if (action === "pour" || action === "waste") return `${action === "pour" ? "Pour" : "Waste"}, ${amount ? `${amount} ml` : "no amount yet"}`;
  return action === "open" ? "Open bottle" : action === "close" ? "Close empty bottle" : action === "undo" ? "Undo last" : "Unfinished entry";
}

/** Entries with no bottle card to finish or cancel them on: every one without Service access, otherwise those
    whose bottle is finished or not listed. This is the only place they can be seen and removed. */
export function ServiceKeptEntries({ forms, selectedId, denied, confirmed, unanswered, bottles, refText, disabled, onRemove }: {
  forms: ServiceForm["forms"]; selectedId: string | null; denied: boolean; confirmed: SentCommand | null; unanswered: SentCommand | null;
  bottles: LocatedBottle[]; refText: (id: string) => string; disabled: boolean; onRemove: (bottleId: string) => void;
}) {
  const rowOf = (id: string) => bottles.find(row => row.bottle.bottleId === id);
  const onCard = (id: string) => { const row = rowOf(id); return !denied && !!row && (id === selectedId || row.bottle.status !== "closed"); };
  const kept = Object.entries(forms).filter(([id, form]) => serviceFormMeaningful(form) && !onCard(id));
  if (!kept.length) return null;
  const state = (form: BottleForm) => entryMatchesCommand(form, confirmed) ? "recorded" : entryMatchesCommand(form, unanswered) ? "waiting for confirmation"
    // Beside a write-off or sale of the same bottle, "not recorded" would read as if that one wasn’t.
    : entrySettledBy(form, confirmed) || entrySettledBy(form, unanswered) ? "never sent" : "not recorded";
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
