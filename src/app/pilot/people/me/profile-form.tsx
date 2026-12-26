"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { AUDIENCES, displayNameSchema, type Audience, type MyProfile } from "@/domains/pilot/people/port";
import { CARD, outcomeUnknown, useLeaveGuardWithWords, useOnClear } from "../../setup/setup-api";
import { PROFILE_AUDIENCE_WORDS } from "../audience-words";
import { nameProblem } from "../field-checks";
import { OK_NOTICE, RISK_NOTICE, TextField } from "../form-parts";
import { NOT_READY } from "../people-api";
import { useCommand } from "../use-command";

type Values = Pick<MyProfile, "displayName" | "audience">;
/** What became of the last save, which was made from `version`. */
type Outcome = { kind: "saved" | "unknown" | "refused"; text: string; version: number; sent: Values };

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
  const [draft, setDraft] = useState<Partial<Values>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { sending, run } = useCommand(accountId, onSomeoneElse);
  const values: Values = { displayName: draft.displayName ?? profile.displayName, audience: draft.audience ?? profile.audience };
  const changed = values.displayName.trim() !== profile.displayName || values.audience !== profile.audience;
  const held = useLeaveGuardWithWords(sending || changed, sending
    ? "Your profile is still being saved. Wait for the answer, then leave."
    : "Your changes aren't saved. Save them, or press Undo my changes, then leave.");
  const line = useRef<HTMLParagraphElement>(null);
  // The button loses the focus while it is busy. The answer takes it, which also brings it on screen.
  useEffect(() => { if (outcome && document.activeElement === document.body) line.current?.focus(); }, [outcome]);
  const undo = () => { setDraft({}); setProblem(null); setOutcome(null); };
  useOnClear(cleared, undo);

  function edit(change: Partial<Values>) {
    setDraft({ ...draft, ...change });
    setProblem(null);
    setOutcome(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed) return;
    const name = displayNameSchema.safeParse(values.displayName);
    if (!name.success) {
      setProblem(nameProblem(values.displayName));
      (event.currentTarget.elements.namedItem("displayName") as HTMLElement | null)?.focus();
      return;
    }
    const asked: Values = { displayName: name.data, audience: values.audience }, version = profile.profileVersion;
    setOutcome(null);
    const sent = await run("profile", { kind: "save_profile", expectedVersion: version, ...asked });
    if (!sent) return;
    if (sent.ok) {
      setDraft({});
      setOutcome({ kind: "saved", text: "Saved.", version: sent.data.profile.profileVersion, sent: asked });
      onSaved(sent.data.profile);
      return;
    }
    setOutcome({ kind: outcomeUnknown(sent) && sent.code !== NOT_READY ? "unknown" : "refused", text: sent.message, version, sent: asked });
    // What is stored may be newer than the page: the server said so, or the answer was lost.
    onRefresh();
  }

  const moved = outcome !== null && profile.profileVersion > outcome.version;
  const arrived = moved && outcome.kind === "unknown" && profile.displayName === outcome.sent.displayName && profile.audience === outcome.sent.audience;
  const notice = !outcome ? null : arrived ? { ok: true, text: "Saved." }
    : { ok: outcome.kind === "saved", text: moved && outcome.kind === "unknown" ? "We couldn't confirm that save, and your profile has changed since." : outcome.text };
  return (
    <form onSubmit={(event) => void save(event)} noValidate aria-label="Your profile" aria-busy={sending || undefined} className={`${CARD} grid gap-md`}>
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
      {moved && !arrived && outcome.kind !== "saved" ? <StoredNow profile={profile} changed={changed} /> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone={ready ? "primary" : "secondary"} busy={sending} disabled={!changed}>{sending ? "Saving…" : "Save my profile"}</PressButton>
        {changed && !sending ? <PressButton onClick={undo}>Undo my changes</PressButton> : null}
      </div>
    </form>
  );
}

function StoredNow({ profile, changed }: { profile: Values; changed: boolean }) {
  const { name } = PROFILE_AUDIENCE_WORDS[profile.audience as Audience];
  return (
    <div className="rounded-card border border-rule bg-surface-sunken p-md text-control">
      <p>Saved now: <span className="font-medium wrap-anywhere">{profile.displayName}</span>, seen by <span className="font-medium">{name}</span>.</p>
      {changed ? <p className="mt-xs text-ink-soft">Your own changes are still above. Check them before you save again.</p> : null}
    </div>
  );
}
