"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { CARD, useAnswerGuard, useLeaveGuard } from "../setup-api";
import { sendVenueSettings } from "./settings-api";
import { SettingsFields } from "./settings-fields";
import { changedFields, FIELD_NAMES, FIELDS, valuesOf, valueWords } from "./settings-words";

type Notice = { tone: "ok" | "risk"; text: string };
/** What the person has chosen, and the stored settings they chose it from. A save names that version. */
type Draft = { from: VenueSettingsView; values: VenueSettingsValues };

/**
 * One venue's settings. Everyone reads them; an owner edits, checks each change against what is stored, then saves.
 * A refused save shows what is stored now and keeps the person's own choices for another look.
 */
export function VenueSettingsPanel({ venueName, settings, onSaved }: { venueName: string; settings: VenueSettingsView; onSaved: () => void }) {
  const [latest, setLatest] = useState(settings);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [checking, setChecking] = useState(false);
  const [refusedWith, setRefusedWith] = useState<VenueSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const answerGuard = useAnswerGuard();
  // A page read may be older than a refusal or a save this panel has already seen; the higher version is the stored one.
  const stored = settings.settingsVersion >= latest.settingsVersion ? settings : latest;
  const from = draft?.from ?? stored;
  const values = draft?.values ?? valuesOf(stored);
  const changes = changedFields(valuesOf(from), values);
  useLeaveGuard(busy || changes.length > 0);
  // Moving between editing and checking replaces the buttons, so the focus goes to the heading of what is shown.
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [checking]);
  function show(next: boolean) {
    moved.current = true;
    setChecking(next);
  }

  function edit(change: Partial<VenueSettingsValues>) {
    setDraft({ from, values: { ...values, ...change } });
    setNotice(null);
  }
  function startOver() {
    setDraft(null);
    show(false);
    setRefusedWith(null);
    setNotice(null);
  }
  function check(event: FormEvent) {
    event.preventDefault();
    if (busy || changes.length === 0) return;
    setNotice(null);
    show(true);
  }
  async function save() {
    if (busy || changes.length === 0) return;
    setBusy(true);
    setNotice(null);
    const answer = await sendVenueSettings(settings.accountId, settings, from.settingsVersion, values, answerGuard());
    if (!answer) return;
    setBusy(false);
    if (!answer.ok) {
      const unread = answer.code === "VENUE_SETTINGS_STALE" && !answer.current;
      setNotice({ tone: "risk", text: unread ? `${answer.message} Reload the page to see what is saved now.` : answer.message });
      if (answer.status === 409) {
        show(false);
        setRefusedWith(answer.current);
        if (answer.current) {
          setLatest(answer.current);
          // Only what this person changed is carried over; the rest follows what is stored, so nobody else's change is undone.
          const own = Object.fromEntries(changes.map((field) => [field, values[field]]));
          setDraft({ from: answer.current, values: { ...valuesOf(answer.current), ...own } });
        }
      }
      return;
    }
    setLatest({ ...from, ...valuesOf(answer.data), settingsVersion: answer.data.settingsVersion });
    startOver();
    setNotice({ tone: "ok", text: "Saved." });
    onSaved();
  }

  const message = notice ? <p role={notice.tone === "risk" ? "alert" : "status"} className={`text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ready-ink"}`}>{notice.text}</p> : null;
  if (!settings.canEdit) {
    return (
      <section className={CARD} aria-label={`Settings for ${venueName}`}>
        <h2 className="font-serif text-subheading">{venueName}</h2>
        <Stored settings={stored} />
        <p className="mt-md text-control text-ink-soft">Only the restaurant’s owner can change these.</p>
      </section>
    );
  }
  if (checking) {
    return (
      <section className={CARD} aria-label={`Check the changes for ${venueName}`}>
        <h2 ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">Check the changes for {venueName}</h2>
        <dl className="mt-md grid gap-sm text-control">
          {changes.map((field) => <div key={field}>
            <dt className="text-ink-soft">{FIELD_NAMES[field]}</dt>
            <dd>{valueWords(field, from)} <span className="text-ink-soft">becomes</span> <strong className="font-semibold">{valueWords(field, values)}</strong></dd>
          </div>)}
        </dl>
        {changes.includes("timeZone") && from.timeZone !== null ? <p className="mt-md text-control text-ink-soft">Nothing already recorded is moved or changed. Only the way its time is shown can differ.</p> : null}
        {message ? <div className="mt-md">{message}</div> : null}
        <div className="mt-lg flex flex-wrap gap-sm">
          <PressButton tone="primary" busy={busy} onClick={() => void save()}>Save these settings</PressButton>
          <PressButton disabled={busy} onClick={() => { show(false); setNotice(null); }}>Keep editing</PressButton>
        </div>
      </section>
    );
  }
  return (
    <section className={CARD} aria-label={`Settings for ${venueName}`}>
      <h2 ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">{venueName}</h2>
      {refusedWith ? (
        <div className="mt-md rounded-card border border-rule bg-surface-sunken p-md">
          {message}
          <p className="mt-sm text-control">Saved now:</p>
          <Stored settings={refusedWith} />
          <p className="mt-sm text-control text-ink-soft">{changes.length > 0 ? "Your own choices are still below. Check them before you save again." : "Your choices match what is saved now."}</p>
        </div>
      ) : message ? <div className="mt-md">{message}</div> : null}
      <form onSubmit={check} noValidate className="mt-md grid gap-lg">
        <SettingsFields stored={from} values={values} disabled={busy} onEdit={edit} />
        <div className="flex flex-wrap gap-sm">
          <PressButton type="submit" tone="primary" disabled={changes.length === 0}>Check changes</PressButton>
          {draft ? <PressButton onClick={startOver}>Undo my changes</PressButton> : null}
        </div>
      </form>
    </section>
  );
}

function Stored({ settings }: { settings: VenueSettingsValues }) {
  return (
    <dl className="mt-sm grid gap-sm text-control">
      {FIELDS.map((field) => <div key={field}><dt className="text-ink-soft">{FIELD_NAMES[field]}</dt><dd>{valueWords(field, settings)}</dd></div>)}
    </dl>
  );
}
