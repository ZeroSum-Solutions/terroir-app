"use client";

import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { CARD } from "../setup-api";
import { currencyFits, SettingsFields } from "./settings-fields";
import { changedFields, FIELD_NAMES, FIELDS, valueWords } from "./settings-words";
import { useSettingsForm, type FormProps } from "./use-settings-form";

/**
 * One venue's settings. Everyone reads them; an owner edits, checks each change against what is stored, then saves.
 * A save that was refused, or got no answer, keeps the person's own choices for another look beside what is stored now.
 */
export function VenueSettingsPanel({ venueName, hidden, onFinished, onChoices, ...props }: FormProps & { venueName: string; /** Nothing in a hidden page can take the focus. */ hidden: boolean; onFinished: () => void; /** Whether there are choices that could be lost. */ onChoices: (some: boolean) => void }) {
  const { settings } = props;
  const form = useSettingsForm(props);
  const { step, from, values, changes, busy, notice, unfinished } = form;
  const heading = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step);
  // Moving between steps replaces the buttons, so the focus goes to the heading of what is shown, once it is.
  useEffect(() => {
    if (hidden) return;
    if (shownStep.current !== step) heading.current?.focus();
    shownStep.current = step;
  }, [step, hidden]);
  useEffect(() => { if (!unfinished) onFinished(); }, [unfinished, onFinished]);
  const choices = settings.canEdit && changes.length > 0;
  useEffect(() => onChoices(choices), [choices, onChoices]);

  const message = notice ? <>
    <p role={notice.tone === "risk" ? "alert" : "status"} className={`text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ready-ink"}`}>{notice.text}</p>
    {notice.canCheck ? <div className="mt-sm"><PressButton size="sm" disabled={busy} onClick={() => void form.checkStored()}>Check what is saved now</PressButton></div> : null}
  </> : null;
  const card = (title: string, body: ReactNode) => (
    <section className={CARD} aria-label={title === venueName ? `Settings for ${venueName}` : title}>
      <h2 ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">{title}</h2>
      {body}
    </section>
  );

  if (form.unread) return card(venueName, <div className="mt-md">{message}</div>);
  if (!settings.canEdit) {
    return card(venueName, <>
      <Stored settings={settings} />
      <p className="mt-md text-control text-ink-soft">Only the restaurant’s owner can change these.</p>
    </>);
  }
  if (step === "check") {
    return card(`Check the changes for ${venueName}`, <>
      <Changes from={from} to={values} />
      {changes.includes("timeZone") && from.timeZone !== null ? <p className="mt-md text-control text-ink-soft">Nothing already recorded is moved or changed. Only the way its time is shown can differ.</p> : null}
      {changes.includes("currency") && from.currency !== null ? <p className="mt-md text-control text-ink-soft">No amount already recorded is converted or changed.</p> : null}
      {message ? <div className="mt-md">{message}</div> : null}
      <div className="mt-lg flex flex-wrap gap-sm">
        <PressButton tone="primary" busy={busy} onClick={() => void form.save()}>Save these settings</PressButton>
        <PressButton disabled={busy} onClick={() => form.moveOn("edit")}>Keep editing</PressButton>
      </div>
    </>);
  }

  const recorded = settings.recordedCurrencies ?? [];
  const ready = changes.length > 0 && currencyFits(from, recorded, values.currency);
  function check(event: FormEvent) {
    event.preventDefault();
    if (!busy && ready) form.moveOn("check");
  }
  return card(venueName, <>
    {notice?.stored ? (
      <div className="mt-md rounded-card border border-rule bg-surface-sunken p-md">
        {message}
        <p className="mt-sm text-control">Saved now:</p>
        <Stored settings={settings} />
        {changes.length > 0 ? <p className="mt-sm text-control text-ink-soft">Your own choices are still below. Check them before you save again.</p> : null}
      </div>
    ) : message ? <div className="mt-md">{message}</div> : null}
    <form onSubmit={check} noValidate className="mt-md grid gap-lg">
      <SettingsFields stored={from} recorded={recorded} values={values} disabled={busy} onEdit={form.edit} />
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone="primary" disabled={!ready}>Check changes</PressButton>
        {changes.length > 0 ? <PressButton disabled={busy} onClick={form.startOver}>Undo my changes</PressButton> : null}
      </div>
    </form>
  </>);
}

function Changes({ from, to }: { from: VenueSettingsValues; to: VenueSettingsValues }) {
  return (
    <dl className="mt-md grid gap-sm text-control">
      {changedFields(from, to).map((field) => <div key={field}>
        <dt className="text-ink-soft">{FIELD_NAMES[field]}</dt>
        <dd>{valueWords(field, from)} <span className="text-ink-soft">becomes</span> <strong className="font-semibold">{valueWords(field, to)}</strong></dd>
      </div>)}
    </dl>
  );
}

function Stored({ settings }: { settings: VenueSettingsValues }) {
  return (
    <dl className="mt-sm grid gap-sm text-control">
      {FIELDS.map((field) => <div key={field}><dt className="text-ink-soft">{FIELD_NAMES[field]}</dt><dd>{valueWords(field, settings)}</dd></div>)}
    </dl>
  );
}
