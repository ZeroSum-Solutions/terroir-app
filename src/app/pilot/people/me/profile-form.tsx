"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { AUDIENCES, displayNameSchema, type MyProfile } from "@/domains/pilot/people/port";
import { CARD, outcomeUnknown, useLeaveGuardWithWords, useOnClear } from "../../setup/setup-api";
import { useRetryOnReconnect } from "../../shell/connection-notice";
import { PROFILE_AUDIENCE_WORDS } from "../audience-words";
import { nameProblem } from "../field-checks";
import { OK_NOTICE, RISK_NOTICE, TextField } from "../form-parts";
import { NOT_READY } from "../people-api";
import { useCommand } from "../use-command";

type Values = Pick<MyProfile, "displayName" | "audience">;
/** What the person changed, and the version they saw when they began. The server refuses a save from any other version. */
type Draft = { values: Partial<Values>; from: number | null };
/** What became of the last save, which was made from `version`. */
type Outcome = { kind: "saved" | "unknown" | "refused"; text: string; version: number; sent: Values };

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
export function ProfileForm({ accountId, profile, ready, cleared, onSaved, onRefresh, onSomeoneElse }: {
  accountId: string;
  profile: MyProfile;
  /** False while an answer is missing: its own card then holds the page's one red button. */
  ready: boolean;
  cleared: number;
  onSaved: (profile: MyProfile) => void;
  onRefresh: () => void;
  onSomeoneElse: (message: string) => void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null), line = useRef<HTMLParagraphElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { sending, run } = useCommand(accountId, onSomeoneElse);

  const [seen, setSeen] = useState({ version: profile.profileVersion, ready });
  if (seen.version !== profile.profileVersion || seen.ready !== ready) {
    setSeen({ version: profile.profileVersion, ready });
    const { displayName, ...rest } = draft?.values ?? {};
    const left = changesIn({ ...rest, displayName: displayName?.trim() === profile.displayName ? undefined : displayName }, profile);
    setDraft(draft && Object.keys(left).length > 0 ? { ...draft, values: left } : null);
    // The answer that the refusal asked for has been given.
    if (ready && !seen.ready && outcome?.kind === "refused") setOutcome(null);
  }

  const values: Values = { displayName: profile.displayName, audience: profile.audience, ...draft?.values };
  const changed = values.displayName.trim() !== profile.displayName || values.audience !== profile.audience;
  const moved = outcome !== null && profile.profileVersion > outcome.version;
  /** Nobody knows what the last save did. That is said, and can be settled by saving, until a newer version has been read. */
  const unsure = outcome?.kind === "unknown" && !moved;
  useRetryOnReconnect(unsure, onRefresh);
  const held = useLeaveGuardWithWords(sending || changed, sending ? "Your profile is still being saved. Wait for the answer, then leave."
    : unsure ? "We don't know if your changes were saved. Save them again, or press Undo my changes, then leave."
      : "Your changes aren't saved. Save them, or press Undo my changes, then leave.");
  // The answer takes the focus, which also brings it on screen: after "Go" on a phone the name field is far above it.
  useEffect(() => { if (outcome) line.current?.focus(); }, [outcome]);

  function restart(next: Draft | null) {
    setDraft(next);
    setProblem(null);
    if (!unsure) setOutcome(null);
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
    const asked: Values = { displayName: name.data, audience: values.audience }, version = draft?.from ?? profile.profileVersion;
    setOutcome(null);
    const sent = await run("profile", { kind: "save_profile", expectedVersion: version, ...asked });
    if (!sent) return;
    if (sent.ok) {
      setDraft(null);
      setOutcome({ kind: "saved", text: "Saved.", version: sent.data.profile.profileVersion, sent: asked });
      onSaved(sent.data.profile);
      return;
    }
    const unknown = outcomeUnknown(sent) && sent.status !== 429 && sent.code !== NOT_READY;
    // After a refusal the page shows what is stored now, so the next save starts from there.
    if (!unknown) setDraft((now) => now && { ...now, from: null });
    setOutcome({ kind: unknown ? "unknown" : "refused", text: sent.message, version, sent: asked });
    // What is stored may be newer than the page: the server said so, or the answer was lost.
    onRefresh();
  }

  const arrived = moved && outcome.kind === "unknown" && profile.displayName === outcome.sent.displayName && profile.audience === outcome.sent.audience;
  // An answer to a save that was sent twice can be older than what is stored. Then "Saved." would be about something else.
  const notice = !outcome || (moved && outcome.kind === "saved") ? null : arrived ? { ok: true, text: "Saved." }
    : { ok: outcome.kind === "saved", text: moved && outcome.kind === "unknown" ? "We couldn't confirm that save, and your profile has changed since." : outcome.text };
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
      {notice ? <p ref={line} tabIndex={-1} role={notice.ok ? "status" : "alert"} className={`${notice.ok ? OK_NOTICE : RISK_NOTICE} outline-none`}>{notice.text}</p> : null}
      {moved && outcome.kind !== "saved" && (changed || !arrived) ? <StoredNow profile={profile} changed={changed} /> : null}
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
    <div className="rounded-card border border-rule bg-surface-sunken p-md text-control">
      <p>Saved now: <span className="font-medium wrap-anywhere">{profile.displayName}</span>, seen by <span className="font-medium">{name}</span>.</p>
      {changed ? <p className="mt-xs text-ink-soft">Your own changes are still above. Check them before you save again.</p> : null}
    </div>
  );
}
