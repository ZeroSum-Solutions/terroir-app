"use client";

import { useId } from "react";
import { MODE_CONTENT, PERSONA_MODES, type PersonaMode } from "@/domains/personas/preferences";

export function ModeSwitch({ value, onChange, disabled = false }: { value: PersonaMode; onChange: (mode: PersonaMode) => void; disabled?: boolean }) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0 flex-1 sm:flex-none">
      <legend className="sr-only">Experience mode</legend>
      <label className="block sm:hidden"><span className="sr-only">Experience mode</span><select aria-label="Experience mode" value={value} onChange={(event) => onChange(event.target.value as PersonaMode)} className="block min-h-11 w-full min-w-0 rounded-pill border border-edge bg-surface px-sm text-control text-ink focus-ring disabled:text-ink-disabled">{PERSONA_MODES.map((mode) => <option key={mode} value={mode}>{MODE_CONTENT[mode].label}</option>)}</select></label>
      <div className="hidden max-w-full gap-3xs rounded-pill border border-edge bg-surface-sunken p-3xs sm:inline-flex">
        {PERSONA_MODES.map((mode) => (
          <label key={mode} className="cursor-pointer">
            <input className="peer sr-only" type="radio" name={name} value={mode} checked={value === mode} onChange={() => onChange(mode)} />
            <span className="flex min-h-11 items-center rounded-pill px-sm text-control text-ink-soft peer-checked:bg-surface-raised peer-checked:text-mark peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-disabled:cursor-not-allowed peer-disabled:text-ink-disabled">
              {MODE_CONTENT[mode].label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
