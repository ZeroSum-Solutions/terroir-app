"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { AUDIENCES, displayNameSchema, type MyProfile } from "@/domains/pilot/people/port";
import { CARD, useLeaveGuardWithWords, useOnClear } from "../../setup/setup-api";
import { useRetryOnReconnect } from "../../shell/connection-notice";
import { PROFILE_AUDIENCE_WORDS } from "../audience-words";
import { nameProblem } from "../field-checks";
import { OK_NOTICE, RISK_NOTICE, TextField } from "../form-parts";
import { maybeDone, STILL_UNKNOWN, useCommand } from "../use-command";
import type { Missing } from "./missing-answer";

type Values = Pick<MyProfile, "displayName" | "audience">;
/** What the person changed, and the version that was on the page when they began. */
type Draft = { values: Partial<Values>; from: number };
/**
 * What became of the last save. `version` is the one it made, or the one it refused to change. `unsaved`: something the
 * person did is not stored, which a read found out, so what is stored goes with it.
 */
type Outcome = { kind: "saved" | "refused" | "unsaved"; text: string; version: number };
/** A save without an answer, made from `version`. Only a newer version tells what it did: a refusal of a later save doesn't. */
type Doubt = { text: string; version: number; sent: Values };
const SAVED = "Saved.";
const FIRST_ONLY = "Your first save worked. What you changed after that is not saved.";
const UNCONFIRMED = "We couldn't confirm that save, and your profile has changed since.";
const MAY_ARRIVE = "Your profile is stored as you see it here. What you sent before that got no answer, and could still arrive.";

/** A field that holds what is stored is not a change. Kept as one, it would hide what another device stores later. */
function changesIn(values: Partial<Values>, stored: Values): Partial<Values> {
  const { displayName, audience } = values;
  return {
    ...(displayName === undefined || displayName === stored.displayName ? {} : { displayName }),
    ...(audience === undefined || audience === stored.audience ? {} : { audience }),
  };
}

/**
 * The name and who can see the profile. The page owns what is stored. This form keeps only what the person changed, so a newer
 * version from another device shows through wherever they changed nothing.
 */
export function ProfileForm({ accountId, profile, missing, cleared, onSaved, onRefresh, onSomeoneElse, onOpen }: {
  accountId: string;
  profile: MyProfile;
  /** While an answer is missing, its own card holds the page's one red button. */
  missing: Missing | null;
  cleared: number;
  onSaved: (profile: MyProfile) => void;
  onRefresh: () => void;
  onSomeoneElse: (message: string) => void;
  /** True from sending until it is known what became of it. The page still knows it when this form is gone. */
  onOpen: (open: boolean) => void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null), line = useRef<HTMLParagraphElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [doubt, setDoubt] = useState<Doubt | null>(null);
  const [answers, setAnswers] = useState(0);
  const { sending, run } = useCommand(accountId, (message) => onSomeoneElse(doubt ? `${message} ${STILL_UNKNOWN}` : message));

  const [seen, setSeen] = useState({ profile, missing });
  if (seen.profile.profileVersion !== profile.profileVersion || seen.missing !== missing) {
    setSeen({ profile, missing });
    const { displayName, ...rest } = draft?.values ?? {};
    // The old name with a space behind it is not a change either, and phones add one.
    const same = displayName === undefined || displayName.trim() === seen.profile.displayName;
    const left = changesIn(same ? rest : { ...rest, displayName }, profile);
    setDraft(draft && Object.keys(left).length > 0 ? { ...draft, values: left } : null);
    // The answer that the refusal asked for has been given.
    if (seen.missing !== null && seen.missing !== missing && outcome?.kind === "refused") setOutcome(null);
  }

  const values: Values = { displayName: profile.displayName, audience: profile.audience, ...draft?.values };
  const changed = values.displayName.trim() !== profile.displayName || values.audience !== profile.audience;
  const newerThan = (version: number | undefined) => version !== undefined && profile.profileVersion > version;
  if (doubt !== null && !sending && newerThan(doubt.version)) {
    const arrived = profile.displayName === doubt.sent.displayName && profile.audience === doubt.sent.audience, more = changed || outcome !== null;
    setDoubt(null);
    setOutcome({ kind: arrived && !more ? "saved" : "unsaved", text: !arrived ? UNCONFIRMED : more ? FIRST_ONLY : SAVED, version: profile.profileVersion });
  }
  const unsure = doubt !== null;
  useEffect(() => onOpen(sending || unsure), [sending, unsure, onOpen]);
  useRetryOnReconnect(unsure || outcome?.kind === "refused", onRefresh);
  const held = useLeaveGuardWithWords(sending || changed, sending ? "Your profile is still being saved. Wait for the answer, then leave."
    : unsure ? "We don't know if your changes were saved. Save them again to be sure. If you undo them here and leave, they may still have been saved."
      : "Your changes aren't saved. Save them, or press Undo my changes, then leave.");
  // The answer takes the focus, which also brings it on screen: after "Go" on a phone the name field is far above it.
  // Someone who went on to another part of the page keeps it there.
  useEffect(() => {
    const here = document.activeElement;
    if (answers > 0 && (here === document.body || form.current?.contains(here))) line.current?.focus();
  }, [answers]);

  function restart(next: Draft | null) {
    setDraft(next);
    setProblem(null);
    setOutcome(null);
  }
  useOnClear(cleared, () => restart(null));
  function edit(change: Partial<Values>) {
    const left = changesIn({ ...draft?.values, ...change }, profile);
    restart(Object.keys(left).length > 0 ? { values: left, from: draft?.from ?? profile.profileVersion } : null);
  }
  const nameField = () => form.current?.elements.namedItem("displayName") as HTMLElement | null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed && !unsure) return;
    const name = displayNameSchema.safeParse(values.displayName);
    if (!name.success) {
      setProblem(nameProblem(values.displayName));
      nameField()?.focus();
      return;
    }
    // What is stored is on the page, beside the changes when it is newer than they are. So a save starts from there.
    const asked: Values = { displayName: name.data, audience: values.audience }, version = profile.profileVersion;
    setOutcome(null);
    const sent = await run("profile", { kind: "save_profile", expectedVersion: version, ...asked });
    if (!sent) return;
    setAnswers((count) => count + 1);
    if (sent.ok) {
      const { outcome: what, profile: now } = sent.data;
      setDraft(null);
      // Nothing had to change, so the save before it has not arrived. It still can.
      if (what === "unchanged" && doubt !== null && now.profileVersion === doubt.version) setDoubt({ ...doubt, text: MAY_ARRIVE });
      else { setDoubt(null); setOutcome({ kind: "saved", text: SAVED, version: now.profileVersion }); }
      onSaved(now);
      return;
    }
    if (maybeDone(sent)) setDoubt({ text: sent.message, version, sent: asked });
    else setOutcome({ kind: "refused", text: sent.message, version });
    // What is stored may be newer than the page: the server said so, or the answer was lost.
    onRefresh();
  }

  function notice(): { ok: boolean; text: string } | null {
    if (sending) return null;
    if (!outcome) return doubt && { ok: false, text: doubt.text };
    if (outcome.kind !== "saved") return { ok: false, text: unsure ? `${outcome.text} ${STILL_UNKNOWN}` : outcome.text };
    // A save that was sent twice gets its first answer, which can be older than what is stored.
    return { ok: true, text: newerThan(outcome.version) ? "Your changes were saved. After that, your profile was changed on another page or device." : outcome.text };
  }
  const said = notice(), ready = missing === null;
  const showStored = (changed && newerThan(draft?.from)) || outcome?.kind === "unsaved" || (outcome?.kind === "refused" && newerThan(outcome.version));
  return (
    <form ref={form} onSubmit={(event) => void save(event)} noValidate aria-label="Your profile" aria-busy={sending || undefined} className={`${CARD} grid gap-md`}>
      <TextField id={id} name="displayName" problems={{ displayName: problem }} label="Name" hint="Other people see this. It can be a nickname."
        value={values.displayName} readOnly={sending} autoCapitalize="words" autoComplete="nickname" onChange={(event) => edit({ displayName: event.target.value })} />
      <div>
        <p className="text-control">Handle</p>
        <p className="text-control font-medium wrap-anywhere">@{profile.handle}</p>
        <p className="text-control text-ink-soft">You can&apos;t change it.</p>
      </div>
      <fieldset className="grid gap-xs" disabled={sending}>
        <legend className="mb-xs text-control">Who can see your profile</legend>
        {AUDIENCES.map((level) => (
          <label key={level} htmlFor={`${id}-${level}`} className="grid min-h-11 grid-cols-[auto_1fr] items-start gap-x-sm rounded-card border border-rule p-sm text-control has-[:checked]:border-mark">
            <input id={`${id}-${level}`} type="radio" name="audience" value={level} checked={values.audience === level} onChange={() => edit({ audience: level })} className="row-span-2 mt-0.5 size-5 focus-ring" />
            <span className="font-medium">{PROFILE_AUDIENCE_WORDS[level].name}</span>
            <span className="text-ink-soft">{PROFILE_AUDIENCE_WORDS[level].line}</span>
          </label>
        ))}
      </fieldset>
      <p className="text-control text-ink-soft">Whatever you choose, your profile never shows your email address, your country, your bottles or where you keep them. People who follow you already keep following you.</p>
      {said ? <p ref={line} tabIndex={-1} role={said.ok ? "status" : "alert"} className={`${said.ok ? OK_NOTICE : RISK_NOTICE} outline-none`}>{said.text}</p> : null}
      {showStored && !sending ? <StoredNow profile={profile} changed={changed} /> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone={ready ? "primary" : "secondary"} busy={sending} disabled={!changed && !unsure}>{sending ? "Saving…" : "Save my profile"}</PressButton>
        {changed && !sending ? <PressButton onClick={() => { restart(null); nameField()?.focus(); }}>Undo my changes</PressButton> : null}
      </div>
    </form>
  );
}

function StoredNow({ profile, changed }: { profile: Values; changed: boolean }) {
  const { name } = PROFILE_AUDIENCE_WORDS[profile.audience];
  return (
    <div role="status" className="rounded-card border border-rule bg-surface-sunken p-md text-control">
      <p>Saved now: <span className="font-medium wrap-anywhere">{profile.displayName}</span>, seen by <span className="font-medium">{name}</span>.</p>
      {changed ? <p className="mt-xs text-ink-soft">Your own changes are still above. Check them before you save.</p> : null}
    </div>
  );
}
