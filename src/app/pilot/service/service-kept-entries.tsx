"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { serviceFormMeaningful, type BottleForm, type ServiceForm } from "@/domains/custody/service-form";
import type { LocatedBottle } from "@/domains/custody/stock-read";

type ServiceCommand = Extract<PhysicalRequest, { action: "service" }>["command"];

/** The confirmed command says exactly what this entry says. An entry edited after it was sent is a different one. */
export function entryMatchesCommand(draft: BottleForm, command: ServiceCommand | null): boolean {
  if (!command || command.bottleId !== draft.bottle.bottleId || command.expectedVersion !== draft.bottle.stateVersion || command.kind !== draft.action) return false;
  if (command.kind === "open") return command.preservationMethod === draft.preservationMethod;
  if (command.kind === "pour") return command.amountMl === Number(draft.amount);
  if (command.kind === "waste") return command.amountMl === Number(draft.amount) && command.reason === draft.reason.trim();
  return true;
}

function entryWords({ action, amount }: BottleForm): string {
  if (action === "pour" || action === "waste") return `${action === "pour" ? "Pour" : "Waste"}, ${amount ? `${amount} ml` : "no amount yet"}`;
  return action === "open" ? "Open bottle" : action === "close" ? "Close empty bottle" : action === "undo" ? "Undo last" : "Unfinished entry";
}

/** Without Service access the bottle cards are gone, so this is the only way to see and remove entries left on the device. */
export function ServiceKeptEntries({ forms, last, bottles, refText, disabled, onRemove }: {
  forms: ServiceForm["forms"]; last: ServiceCommand | null; bottles: LocatedBottle[]; refText: (id: string) => string;
  disabled: boolean; onRemove: (bottleId: string) => void;
}) {
  const kept = Object.entries(forms).filter(([, form]) => serviceFormMeaningful(form));
  if (!kept.length) return null;
  return <section aria-label="Entries kept on this device" className="rounded-card border border-edge bg-surface p-md">
    <h3 className="font-serif text-subheading">Entries kept on this device</h3>
    <p className="mt-xs text-control text-ink-soft">These were started before Service access changed. Removing one only clears it from this device. It doesn’t change stock.</p>
    <ul className="mt-sm space-y-sm">{kept.map(([id, form]) => {
      const name = `${bottles.find(row => row.bottle.bottleId === id)?.identity.wineName ?? "Bottle no longer listed"}, bottle ${refText(id)}`;
      return <li key={id} className="flex flex-wrap items-center justify-between gap-sm">
        <p className="text-control"><span className="font-medium">{name}</span><span className="block text-ink-soft">{entryWords(form)} · {entryMatchesCommand(form, last) ? "recorded" : "not recorded"}</span></p>
        <PressButton aria-label={`Remove entry: ${name}`} disabled={disabled} onClick={() => onRemove(id)}>Remove entry</PressButton>
      </li>;
    })}</ul>
  </section>;
}
