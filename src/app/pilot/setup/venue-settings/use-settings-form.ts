"use client";

import { useRef, useState } from "react";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { outcomeUnknown, useAnswerGuard, useLeaveGuard } from "../setup-api";
import { sendSave } from "./settings-api";
import { changedFields, valuesOf, type Field } from "./settings-words";

export type FormProps = {
  /** The newest settings the page has. The page owns them; this form never keeps a copy of its own. */
  settings: VenueSettingsView;
  /** Reads them again. Null when they could not be read, or the page has moved on. */
  refresh: () => Promise<VenueSettingsView | null>;
  /** Another account is signed in now, so this one's page has to go. */
  onSomeoneElse: (message: string) => void;
  /** This account may not save here now, so the page is hidden until the server says what it may see. */
  onRefused: (message: string, status: number) => void;
  /** Grows when the person asks to drop their choices while the page is hidden. A save on its way still holds the page. */
  cleared: number;
};
/**
 * What the person has chosen, and the stored settings they chose it from. A save names that version. `sent` are the
 * settings that saves still in doubt changed; it goes with the choices, so one that was given up never comes back.
 */
type Draft = { from: VenueSettingsView; values: VenueSettingsValues; sent: Field[] };
/**
 * What became of the saves made from `version`. `refusal` is the server's words for the last one, if it said no. With
 * `unknown`, one of them got no clear answer: it can still arrive while that version is the stored one. Once a newer
 * one is stored it was made or never will be, and any other save from the same version is refused, so two can never both be made.
 */
type Problem = { refusal: string | null; unknown: boolean; version: number; unread: boolean };
export type Notice = { tone: "ok" | "risk"; text: string; /** Also shows what is saved now. */ stored: boolean; canCheck: boolean };

const UNKNOWN = "We don’t know if this was saved";
function problemNotice({ refusal, unknown, unread, version }: Problem, settings: VenueSettingsView): Notice {
  // Nothing tells whose save the newer version was, also when it holds the same choices. So it is shown and never called theirs.
  if (settings.settingsVersion > version) return { tone: "risk", text: unknown || refusal === null ? "We couldn’t confirm that save. Look at what is saved now." : refusal, stored: true, canCheck: false };
  const doubt = !unknown ? null : refusal !== null ? "We also don’t know if your earlier save was made. It may still go through."
    : unread ? `${UNKNOWN}, and we can’t show what is saved now.` : `${UNKNOWN}. It isn’t there yet, but it may still go through. If you save again, only one of the two can be made.`;
  const words = [refusal, doubt, unread && refusal !== null ? "We can’t show what is saved now." : null];
  return { tone: "risk", text: words.filter(Boolean).join(" "), stored: false, canCheck: unknown || unread };
}
function savedNotice(version: number, settings: VenueSettingsView): Notice {
  const text = version >= settings.settingsVersion ? "Saved." : "Your earlier save went through, and the settings have changed since. This is what is saved now.";
  return { tone: "ok", text, stored: false, canCheck: version > settings.settingsVersion };
}

export function useSettingsForm({ settings, refresh, onSomeoneElse, onRefused, cleared }: FormProps) {
  const [step, setStep] = useState<"edit" | "check">("edit");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The version the last save was confirmed as. */
  const [saved, setSaved] = useState<number | null>(null);
  /** The highest version any save was confirmed as. It outlives the note: nothing older is ever shown as what is stored. */
  const [confirmed, setConfirmed] = useState(0);
  const [owner, setOwner] = useState(settings.canEdit);
  /** The answer that turned an owner's page into a staff page. Right after a confirmed save there was nothing to clear. */
  const [takenBy, setTakenBy] = useState<VenueSettingsView | null>(null);
  const [clearedAt, setClearedAt] = useState(cleared);
  const working = useRef(false);
  const answerGuard = useAnswerGuard();

  // After a save, the person's own choices move on top of each newer version, whichever read brought it. A setting they
  // sent and then put back is their choice too, so a save that arrives after all can't quietly undo that.
  if (problem && draft && settings.settingsVersion > draft.from.settingsVersion) {
    const next = { ...valuesOf(settings), ...Object.fromEntries([...draft.sent, ...changedFields(draft.from, draft.values)].map((field) => [field, draft.values[field]])) };
    setDraft(changedFields(settings, next).length > 0 ? { ...draft, from: settings, values: next } : null);
    setStep("edit");
  }
  // Someone who is no longer an owner has given up their choices. If they are one again, they start from what is stored
  // by then. Only a save that may have been made is still worth telling them.
  if (owner !== settings.canEdit) {
    setOwner(settings.canEdit);
    setTakenBy(owner && saved === null ? settings : null);
    setDraft(null);
    setStep("edit");
    setSaved(null);
    setProblem(problem?.unknown ? { ...problem, refusal: null } : null);
  }

  const from = draft?.from ?? settings;
  const values = draft?.values ?? valuesOf(settings);
  const changes = changedFields(from, values);
  const unfinished = settings.canEdit && (busy || changes.length > 0);
  useLeaveGuard(unfinished);

  /** A save without an answer can still be made. */
  const mayArrive = problem !== null && problem.unknown && settings.settingsVersion === problem.version;

  /** Ends what was said about the last save, except that it can still arrive. */
  function moveOn(next: "edit" | "check") {
    setStep(next);
    setSaved(null);
    setProblem(mayArrive ? { ...problem, refusal: null } : null);
  }
  function edit(change: Partial<VenueSettingsValues>) {
    const next = { ...values, ...change };
    setDraft(changedFields(from, next).length > 0 || mayArrive ? { from, values: next, sent: mayArrive && draft ? draft.sent : [] } : null);
    moveOn("edit");
  }
  function startOver() {
    setDraft(null);
    moveOn("edit");
  }

  if (clearedAt !== cleared) {
    setClearedAt(cleared);
    startOver();
  }

  /** One send or check at a time. It always ends, and touches nothing once the page or the session has moved on. */
  async function work(run: (here: () => boolean) => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try { await run(answerGuard()); } finally {
      working.current = false;
      setBusy(false);
    }
  }
  /** Reads what is stored after a save that was not confirmed, and says what is known. */
  async function look(after: Problem, here: () => boolean) {
    const now = await refresh();
    if (here()) setProblem({ ...after, unread: now === null });
  }
  const save = () => work(async (here) => {
    if (changes.length === 0) return;
    const { businessId, venueId, settingsVersion } = from;
    const sent = await sendSave({ requestKey: crypto.randomUUID(), businessId, venueId, expectedVersion: settingsVersion, settings: values }, from);
    if (!here()) return;
    if (sent.ok) {
      setDraft(null);
      setProblem(null);
      setStep("edit");
      setSaved(sent.data.settingsVersion);
      setConfirmed(sent.data.settingsVersion);
      setTakenBy(null);
      // An answer to a save doesn't say what this person may see or change by now. Only a read does.
      void refresh();
    } else if (sent.code === ACCOUNT_CHANGED) onSomeoneElse(sent.message);
    else {
      const unknown = outcomeUnknown(sent);
      const earlier = problem !== null && problem.unknown && problem.version === settingsVersion;
      // "Nothing you entered was saved" is about this save only, and the earlier one may be what is stored.
      const silent = unknown || (earlier && sent.code === "VENUE_SETTINGS_STALE");
      const after = { refusal: silent ? null : sent.message, unknown: unknown || earlier, version: settingsVersion, unread: false };
      // Choices cleared while the save was on its way stay cleared.
      setDraft((mine) => mine ? { ...mine, sent: [...earlier ? mine.sent : [], ...changes] } : null);
      if (sent.status === 401 || sent.status === 403) {
        setProblem(after.unknown ? { ...after, refusal: null } : null);
        onRefused(sent.message, sent.status);
      } else await look(after, here);
      if (here()) setStep("edit");
    }
  });
  const checkStored = () => work(async (here) => { if (problem) await look(problem, here); else await refresh(); });

  /** The last save is newer than anything read so far, so there is nothing true to show yet. */
  const unread = confirmed > settings.settingsVersion;
  const notice = problem ? problemNotice(problem, settings) : saved !== null ? savedNotice(saved, settings)
    : unread ? { tone: "ok" as const, text: "These settings have changed since they were last read here.", stored: false, canCheck: true } : null;
  return { step, moveOn, from, values, changes, busy, notice, unfinished, unread, demoted: takenBy === settings, edit, startOver, save, checkStored };
}
