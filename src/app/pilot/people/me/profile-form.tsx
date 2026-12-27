"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { AUDIENCES, displayNameSchema, type MyProfile } from "@/domains/pilot/people/port";
import { CARD, useLeaveGuardWithWords, useOnClear } from "../../setup/setup-api";
import { useRetryOnReconnect } from "../../shell/connection-notice";
import { PROFILE_AUDIENCE_WORDS } from "../audience-words";
import { nameProblem } from "../field-checks";
import { OK_NOTICE, RISK_NOTICE, TextField } from "../form-parts";
import { maybeDone, STILL_UNKNOWN, useCommand, wordsAfter } from "../use-command";
import { useFocusTrail } from "../use-focus-trail";

type Values = Pick<MyProfile, "displayName" | "audience">;
/** What the person changed, and the version that was on the page when they began. */
type Draft = { values: Partial<Values>; from: number };
/** The answers that the server asks for before some changes. True while one is missing. */
type Owes = { age: boolean; consent: boolean };
/** The answers that are stored, by what was heard last: a read, or an answer given here since then, which tells only about itself. */
export type Heard = { [Answer in keyof Owes]?: true };
/** How often each question went from this page because its answer was stored. */
export type Times = Record<keyof Owes, number>;
/**
 * What became of the last save. `version` is the one it made, or the one it refused to change. `asks` is the answer that a
 * refusal waits for, and `answered` is that refusal once it was given. `found`: a read told it, and what is stored is not
 * what the person saw here, so that goes with it.
 */
type Outcome = { kind: "saved" | "refused" | "answered" | "found"; text: string; version: number; asks?: keyof Owes };
/**
 * A save without an answer, made from `version`. Only a newer version tells what it did: a refusal of a later save doesn't.
 * `before` is what the form showed until that version came. `checked`: what is stored was confirmed since, without this save.
 */
type Doubt = { text: string; version: number; sent: Values; before?: Values; checked?: true };
const SAVED = "Saved.";
const AFTER_ALL = "What you sent before was saved after all.";
const UNCONFIRMED = "We couldn't confirm that save, and your profile has changed since.";
const READY = "Your changes aren't saved yet. You can save them now.";
const MAY_ARRIVE = "What you sent before got no answer, and could still arrive.";
const same = (one: Values, other: Values) => one.displayName.trim() === other.displayName.trim() && one.audience === other.audience;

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
export function ProfileForm({ accountId, profile, owes, heard, times, cleared, onSaved, onRefresh, onSomeoneElse, onOpen }: {
  accountId: string;
  profile: MyProfile;
  /** While one is missing, its own card holds the page's one red button. */
  owes: Owes;
  /** Another one with each read and each answer given here, also when it says the same. */
  heard: Heard;
  times: Times;
  cleared: number;
  onSaved: (profile: MyProfile) => void;
  onRefresh: () => void;
  /** `unknown`: a save before the refused one still has no answer. */
  onSomeoneElse: (message: string, unknown: boolean) => void;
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
  const { sending, run } = useCommand(accountId, (message) => onSomeoneElse(message, doubt !== null));

  const [seen, setSeen] = useState({ profile, heard });
  const latest = useRef({ owes, times });
  useEffect(() => { latest.current = { owes, times }; });
  let open = doubt;
  if (seen.profile.profileVersion !== profile.profileVersion) {
    setSeen({ ...seen, profile });
    if (open && profile.profileVersion > open.version) setDoubt(open = { ...open, before: { ...seen.profile, ...draft?.values } });
    const { displayName, ...rest } = draft?.values ?? {};
    // The old name with a space behind it is not a change either, and phones add one.
    const old = displayName === undefined || displayName.trim() === seen.profile.displayName;
    const left = changesIn(old ? rest : { ...rest, displayName }, profile);
    setDraft(draft && Object.keys(left).length > 0 ? { ...draft, values: left } : null);
  } else if (seen.heard !== heard) {
    setSeen({ ...seen, heard });
    // The answer that the refusal asked for has been given, here or elsewhere. One to the other question says nothing about it.
    if (outcome?.asks && heard[outcome.asks]) setOutcome({ ...outcome, kind: "answered" });
  }

  const values: Values = { displayName: profile.displayName, audience: profile.audience, ...draft?.values };
  const changed = !same(values, profile);
  const newerThan = (version: number | undefined) => version !== undefined && profile.profileVersion > version;
  if (open !== null && !sending && newerThan(open.version)) {
    const arrived = same(open.sent, profile), all = arrived && same(open.before ?? values, profile);
    setDoubt(null);
    setOutcome({ kind: all ? "saved" : "found", text: all ? SAVED : arrived ? AFTER_ALL : UNCONFIRMED, version: profile.profileVersion });
  }
  const unsure = doubt !== null;
  useEffect(() => onOpen(sending || unsure), [sending, unsure, onOpen]);
  useRetryOnReconnect(unsure || outcome?.kind === "refused" || outcome?.kind === "answered", onRefresh);
  const held = useLeaveGuardWithWords(sending || changed, sending ? "Your profile is still being saved. Wait for the answer, then leave."
    : unsure ? "We don't know if your changes were saved. Save them again to be sure. If you undo them here and leave, they may still have been saved."
      : "Your changes aren't saved. Save them, or press Undo my changes, then leave.");
  // The answer takes the focus, which also brings it on screen: after "Go" on a phone the name field is far above it.
  // Someone who went on to another part of the page keeps it there.
  useEffect(() => {
    const here = document.activeElement;
    if (answers > 0 && (here === document.body || form.current?.contains(here))) line.current?.focus();
  }, [answers]);
  // A read can take away what has the focus: that line, or "Undo my changes".
  const trail = useFocusTrail();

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
      if (what === "unchanged" && doubt !== null && now.profileVersion === doubt.version) setDoubt((last) => last && { ...last, text: MAY_ARRIVE, checked: true });
      else { setDoubt(null); setOutcome({ kind: "saved", text: SAVED, version: now.profileVersion }); }
      onSaved(now);
      return;
    }
    if (maybeDone(sent)) setDoubt({ text: wordsAfter(unsure, sent), version, sent: asked });
    else {
      const asks = sent.code === "PEOPLE_AGE_NEEDED" ? "age" : sent.code === "PEOPLE_CONSENT_NEEDED" ? "consent" : undefined, now = latest.current;
      // Its question was answered while this was on its way. That came too late for it, and is not asked for again.
      const given = asks && !now.owes[asks] && now.times[asks] > times[asks];
      setOutcome({ kind: given ? "answered" : "refused", text: sent.message, version, asks });
    }
    // What is stored may be newer than the page: the server said so, or the answer was lost.
    onRefresh();
  }

  function notice(): { ok: boolean; text: string } | null {
    if (sending) return null;
    if (!outcome || (outcome.kind === "answered" && unsure)) return doubt && { ok: false, text: doubt.text };
    // The same line says it, so that the focus stays where the refusal was.
    if (outcome.kind === "answered") return changed && !owes.age && !owes.consent ? { ok: true, text: READY } : null;
    if (outcome.kind !== "saved") return { ok: false, text: unsure ? `${outcome.text} ${STILL_UNKNOWN}` : outcome.text };
    // A save that was sent twice gets its first answer, which can be older than what is stored.
    return { ok: true, text: newerThan(outcome.version) ? "Your changes were saved. After that, your profile was changed on another page or device." : outcome.text };
  }
  const said = notice();
  const showStored = (changed && newerThan(draft?.from)) || doubt?.checked || outcome?.kind === "found" || (outcome?.kind === "refused" && newerThan(outcome.version));
  return (
    <form ref={form} tabIndex={-1} {...trail} onSubmit={(event) => void save(event)} noValidate aria-label="Your profile" aria-busy={sending || undefined} className={`${CARD} grid gap-md outline-none`}>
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
      {showStored ? <StoredNow profile={profile} changed={changed} /> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone={owes.age || owes.consent ? "secondary" : "primary"} busy={sending} disabled={!changed && !unsure}>{sending ? "Saving…" : "Save my profile"}</PressButton>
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
