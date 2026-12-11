"use client";

import { startTransition, useEffect, useId, useRef, useState } from "react";
import { Search } from "lucide-react";
import { ModeSwitch } from "@/components/terroir-ui/mode-switch";
import { PersonaOnboarding } from "@/components/terroir-ui/persona-onboarding";
import { PressButton } from "@/components/terroir-ui/press-button";
import { RecoveryPanel, type RecoveryState } from "@/components/terroir-ui/recovery-panel";
import type { PreviewWine } from "@/components/terroir-ui/wine-card";
import { clearPreference, defaultPreference, GOAL_LABELS, MODE_CONTENT, readPreference, savePreference, type PersonaMode, type PersonaPreference } from "@/domains/personas/preferences";
import { ComponentStates } from "./component-states";
import { CollectorWorkspace, DiscoveryWorkspace, ServiceWorkspace } from "./persona-workspaces";
import { filterSampleWines, SAMPLE_WINES } from "./sample-data";
import { useServiceRehearsal } from "./service-rehearsal";
import "@/components/terroir-ui/component-states.css";

export function DesignPreview() {
  const [preference, setPreference] = useState<PersonaPreference>(defaultPreference("service"));
  const [personalizing, setPersonalizing] = useState(false);
  const [hasPreference, setHasPreference] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<PreviewWine>(SAMPLE_WINES[0]);
  const [recovery, setRecovery] = useState<RecoveryState>("uncertain");
  const [notice, setNotice] = useState("");
  const searchId = useId();
  const experienceHeading = useRef<HTMLHeadingElement>(null);
  const rehearsal = useServiceRehearsal();
  const content = MODE_CONTENT[preference.mode];
  const wines = filterSampleWines(query);

  useEffect(() => {
    let restored: PersonaPreference | null = null;
    try { restored = readPreference(window.localStorage); } catch { /* Storage can be blocked. */ }
    startTransition(() => {
      if (restored) { setPreference(restored); setHasPreference(true); }
      else setPersonalizing(true);
    });
  }, []);

  function applyPreference(next: PersonaPreference) {
    rehearsal.requestTransition("change persona views", () => {
      setPreference(next);
      setHasPreference(true);
      setPersonalizing(false);
      if (personalizing) experienceHeading.current?.focus();
      setQuery("");
      let saved = false;
      try { saved = savePreference(window.localStorage, next); } catch { /* Browser denied storage. */ }
      setNotice(saved ? "Starting view saved on this browser." : "Your view changed for this visit. Browser storage is unavailable.");
    });
  }

  function switchMode(mode: PersonaMode) { applyPreference(defaultPreference(mode)); }

  function restart() {
    if (rehearsal.hasAttempt) return;
    try { clearPreference(window.localStorage); } catch { /* Onboarding still works without storage. */ }
    setHasPreference(false);
    setPersonalizing(true);
    setNotice("");
  }

  function chooseWine(wine: PreviewWine) {
    setSelected(wine);
    setNotice(`Selected sample wine ${wine.producer} ${wine.name}. ${wine.location}. Physical bottle selection is separate.`);
    return true;
  }

  return (
    <div className="mx-auto max-w-(--container-page)">
      <header className="flex flex-col items-start justify-between gap-md border-b border-rule pb-lg sm:flex-row sm:items-center">
        <div><p className="font-serif text-heading-sm text-ink">Terroir<span className="text-mark">.</span></p><p className="mt-3xs text-control text-grey">Design preview · Sample data only</p></div>
        <div className="flex w-full min-w-0 items-center gap-xs sm:w-auto"><ModeSwitch value={preference.mode} onChange={switchMode} /><PressButton className="shrink-0 px-sm" onClick={() => setPersonalizing(!personalizing)}>Personalize</PressButton></div>
      </header>
      <p className="mt-md text-control text-ink-soft">Every wine and count here is sample data. This preview does not change stock or place orders.</p>
      {personalizing ? <div className="my-xl"><PersonaOnboarding initial={hasPreference ? preference : null} onComplete={applyPreference} onCancel={() => setPersonalizing(false)} /></div> : null}
      <section className="py-xl sm:py-2xl" aria-labelledby="experience-title">
        <p className="text-control font-medium text-mark">{content.label}{preference.serviceRole ? ` · ${preference.serviceRole} view` : ""}</p>
        <h1 id="experience-title" ref={experienceHeading} tabIndex={-1} className="mt-sm max-w-(--container-prose) font-serif text-heading-sm text-ink focus-ring sm:text-heading">{content.title}</h1>
        <p className="mt-sm max-w-(--container-prose) text-body-lg text-ink-soft">{content.description}</p>
        <p className="mt-sm text-control text-grey">Starting task: {GOAL_LABELS[preference.goal]}</p>
      </section>
      <div className="mb-xl">{rehearsal.panel}</div>
      <div className="mb-lg rounded-pill border border-edge bg-surface px-md">
        <label htmlFor={searchId} className="sr-only">Search sample wines or locations</label>
        <div className="flex items-center gap-sm"><Search size={20} strokeWidth={1.75} className="shrink-0 text-grey" aria-hidden="true" /><input id={searchId} type="search" value={query} maxLength={120} onChange={(event) => setQuery(event.target.value)} placeholder="Search wines, vintages or shelf locations…" className="min-h-11 w-full min-w-0 rounded-pill bg-transparent py-sm text-control text-ink focus-ring" /></div>
      </div>
      {preference.mode === "service" ? <div className="grid gap-xl lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]"><ServiceWorkspace wines={wines} selected={selected.id} onSelect={chooseWine} /><RecoveryPanel state={recovery} count={6} onResume={() => { setRecovery("saved"); setNotice("Sample receipt checked. No inventory changed."); }} /></div> : preference.mode === "collector" ? <CollectorWorkspace key={preference.goal} wines={wines} selected={selected.id} onSelect={chooseWine} preference={preference} /> : <DiscoveryWorkspace key={preference.goal} wines={wines} selected={selected.id} onSelect={chooseWine} preference={preference} />}
      <p role="status" className="mt-lg min-h-11 text-control text-ink-soft">{notice || "Choose a sample bottle or open the action panel."}</p>
      <ComponentStates />
      <footer className="mt-xl flex flex-wrap items-center justify-between gap-md border-t border-rule py-lg"><p className="text-control text-grey">One design system. Three starting views.</p><PressButton disabled={rehearsal.hasAttempt} onClick={restart}>Restart onboarding</PressButton></footer>
    </div>
  );
}
