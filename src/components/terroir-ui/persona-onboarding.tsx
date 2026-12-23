"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Compass, MapPin, Wine } from "lucide-react";
import { defaultPreference, GOAL_LABELS, MODE_CONTENT, PERSONA_GOALS, PERSONA_MODES, type PersonaGoal, type PersonaMode, type PersonaPreference, type ServiceRole } from "@/domains/personas/preferences";
import { PressButton } from "./press-button";

const MODE_ICONS = { service: MapPin, collector: Wine, discovery: Compass };

/** `modes` leaves out an experience this account can't open, so nobody picks one that leads nowhere. */
export function PersonaOnboarding({ initial: saved, modes = PERSONA_MODES, onComplete, onCancel, completionLabel = "Open my preview" }: { initial?: PersonaPreference | null; modes?: readonly PersonaMode[]; onComplete: (preference: PersonaPreference) => void; onCancel?: () => void; completionLabel?: string }) {
  const initial = saved && modes.includes(saved.mode) ? saved : null;
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<PersonaMode | null>(initial?.mode ?? null);
  const [goal, setGoal] = useState<PersonaGoal | null>(initial?.goal ?? null);
  const [serviceRole, setServiceRole] = useState<ServiceRole>(initial?.serviceRole ?? "server");
  const heading = useRef<HTMLHeadingElement>(null);
  const name = useId();
  const headingId = useId();

  useEffect(() => { heading.current?.focus(); }, [step]);

  function chooseMode(next: PersonaMode) {
    setMode(next);
    if (mode !== next) setGoal(null);
  }

  function complete() {
    if (!mode || !goal) return;
    onComplete({ ...defaultPreference(mode), goal, ...(mode === "service" ? { serviceRole } : {}) });
  }

  return (
    <section aria-labelledby={headingId} className="rounded-card border border-edge bg-surface p-lg sm:p-xl">
      <p className="text-control text-grey">Make Terroir yours · Step {step + 1} of 3</p>
      <h2 ref={heading} id={headingId} tabIndex={-1} className="mt-sm font-serif text-heading-sm text-ink focus-ring">
        {step === 0 ? "What brings you here?" : step === 1 ? "Where would you like to start?" : "Your starting view"}
      </h2>
      <p className="mt-xs text-control text-ink-soft">These choices shape your view. They do not change your account permissions.</p>
      {step === 0 ? (
        <fieldset className="mt-lg grid gap-sm">
          <legend className="sr-only">Choose an experience</legend>
          {modes.map((option) => {
            const Icon = MODE_ICONS[option];
            return (
              <label key={option} className="cursor-pointer">
                <input type="radio" value={option} className="peer sr-only" name={`${name}-mode`} checked={mode === option} onChange={() => chooseMode(option)} />
                <span className="flex min-h-11 items-center gap-md rounded-lg border border-edge p-md peer-checked:bg-surface-raised peer-checked:text-mark peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus">
                  <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
                  <span><span className="block text-control font-medium">{MODE_CONTENT[option].onboarding}</span><span className="mt-3xs block text-control text-ink-soft">{MODE_CONTENT[option].detail}</span></span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : null}
      {step === 1 && mode ? (
        <div className="mt-lg space-y-lg">
          {mode === "service" ? (
            <fieldset>
              <legend className="mb-xs text-control font-medium text-ink">How do you work with wine?</legend>
              <div className="flex flex-wrap gap-xs">
                {(["owner", "server", "sommelier"] as const).map((role) => (
                  <label key={role} className="cursor-pointer">
                    <input type="radio" value={role} className="peer sr-only" name={`${name}-role`} checked={serviceRole === role} onChange={() => setServiceRole(role)} />
                    <span className="flex min-h-11 items-center rounded-pill border border-edge px-md text-control capitalize peer-checked:bg-surface-raised peer-checked:text-mark peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus">{role}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <fieldset className="grid gap-xs">
            <legend className="mb-xs text-control font-medium text-ink">Your first task</legend>
            {PERSONA_GOALS[mode].map((option) => (
              <label key={option} className="cursor-pointer">
                <input type="radio" value={option} className="peer sr-only" name={`${name}-goal`} checked={goal === option} onChange={() => setGoal(option)} />
                <span className="flex min-h-11 items-center rounded-lg border border-edge px-md py-sm text-control peer-checked:bg-surface-raised peer-checked:text-mark peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus">{GOAL_LABELS[option]}</span>
              </label>
            ))}
          </fieldset>
        </div>
      ) : null}
      {step === 2 && mode && goal ? (
        <div className="mt-lg rounded-lg bg-surface-raised p-md">
          <p className="flex items-center gap-xs text-control font-medium text-mark"><Check size={20} strokeWidth={1.75} aria-hidden="true" />{MODE_CONTENT[mode].label}</p>
          <p className="mt-xs text-body text-ink">{GOAL_LABELS[goal]}</p>
          {mode === "service" ? <p className="mt-xs text-control capitalize text-ink-soft">{serviceRole} view</p> : null}
          <p className="mt-sm text-control text-ink-soft">Switch views whenever you need. Only these presentation preferences are saved on this browser.</p>
        </div>
      ) : null}
      <div className="mt-lg flex flex-wrap justify-between gap-sm">
        {step > 0 ? <PressButton onClick={() => setStep(step - 1)}><ArrowLeft size={16} strokeWidth={1.75} className="me-xs inline" aria-hidden="true" />Back</PressButton> : onCancel ? <PressButton onClick={onCancel}>Keep current view</PressButton> : <span />}
        <PressButton tone="primary" disabled={step === 0 ? !mode : step === 1 ? !goal : false} onClick={() => step === 2 ? complete() : setStep(step + 1)}>
          {step === 2 ? completionLabel : "Continue"}<ArrowRight size={16} strokeWidth={1.75} className="ms-xs inline" aria-hidden="true" />
        </PressButton>
      </div>
    </section>
  );
}
