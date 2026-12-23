"use client";

import { useRef, useState } from "react";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { outcomeUnknown, useAnswerGuard, useLeaveGuard } from "../setup-api";
import { sendSave } from "./settings-api";
import { changedFields, ownChanges, valuesOf } from "./settings-words";

export type FormProps = {
  /** The newest settings the page has. The page owns them; this form never keeps a copy of its own. */
  settings: VenueSettingsView;
  /** Reads them again. Null when they could not be read, or the page has moved on. */
  refresh: () => Promise<VenueSettingsView | null>;
  /** Another account is signed in now, so this one's page has to go. */
  onSomeoneElse: (message: string) => void;
  /** This account may not save here now, so the page is hidden until the server says what it may see. */
  onRefused: (message: string) => void;
  /** Grows when the person asks to drop their choices while the page is hidden. A save on its way still holds the page. */
  cleared: number;
};
/** What the person has chosen, and the stored settings they chose it from. A save names that version. */
type Draft = { from: VenueSettingsView; values: VenueSettingsValues };
/**
 * What became of the saves made from `version`. `refusal` is the server's words for the last one, if it said no. With
 * `unknown`, one of them got no clear answer: it can still arrive while that version is the stored one. Once a newer
 * one is stored it was made or never will be, and any other save from the same version is refused, so two can never both be made.
 */
type Problem = { refusal: string | null; unknown: boolean; version: number; unread: boolean; /** How the choices compare with a newer version. */ newer?: "same" | "different" | "none" };
export type Notice = { tone: "ok" | "risk"; text: string; /** Also shows what is saved now. */ stored: boolean; canCheck: boolean };

const UNKNOWN = "We don’t know if this was saved";
function problemNotice({ refusal, unknown, unread, newer }: Problem): Notice {
  if (newer) {
    // The refusal may be of a second save, and the first one may be what is stored. So it is said only when there was no other.
    const saved = unknown && newer === "same";
    const text = saved ? "Your choices are saved." : unknown || refusal === null ? "These settings changed after you sent that save."
      : newer === "same" ? `${refusal} Your choices match what is saved now.` : refusal;
    return { tone: saved ? "ok" : "risk", text, stored: true, canCheck: false };
  }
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
  const [clearedAt, setClearedAt] = useState(cleared);
  const working = useRef(false);
  const answerGuard = useAnswerGuard();

  // A newer version settles the last save, whichever read brought it: the person's own choices move on top of it.
  if (problem && !problem.newer && settings.settingsVersion > problem.version) {
    const next = { ...valuesOf(settings), ...draft ? ownChanges(draft.from, draft.values) : {} };
    const differs = changedFields(settings, next).length > 0;
    setDraft(differs ? { from: settings, values: next } : null);
    setStep("edit");
    setProblem({ ...problem, newer: draft ? differs ? "different" : "same" : "none" });
  }

  const from = draft?.from ?? settings;
  const values = draft?.values ?? valuesOf(settings);
  const changes = changedFields(from, values);
  const unfinished = settings.canEdit && (busy || changes.length > 0);
  useLeaveGuard(unfinished);

  /** Ends what was said about the last save, unless it can still arrive. */
  function moveOn(next: "edit" | "check") {
    setStep(next);
    setSaved(null);
    if (!problem?.unknown || problem.newer) setProblem(null);
  }
  function edit(change: Partial<VenueSettingsValues>) {
    const next = { ...values, ...change };
    setDraft(changedFields(from, next).length > 0 ? { from, values: next } : null);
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
      // An answer to a save doesn't say what this person may see or change by now. Only a read does.
      void refresh();
    } else if (sent.code === ACCOUNT_CHANGED) onSomeoneElse(sent.message);
    else {
      const unknown = outcomeUnknown(sent);
      const earlier = problem?.unknown === true && problem.version === settingsVersion && !problem.newer;
      const after = { refusal: unknown ? null : sent.message, unknown: unknown || earlier, version: settingsVersion, unread: false };
      if (sent.status === 401 || sent.status === 403) {
        setProblem(after.unknown ? { ...after, refusal: null } : null);
        onRefused(sent.message);
      } else await look(after, here);
      if (here()) setStep("edit");
    }
  });
  const checkStored = () => work(async (here) => { if (problem) await look(problem, here); else await refresh(); });

  /** The last save is newer than anything read so far, so there is nothing true to show yet. */
  const unread = saved !== null && saved > settings.settingsVersion;
  const notice = problem ? problemNotice(problem) : saved === null ? null : savedNotice(saved, settings);
  return { step, moveOn, from, values, changes, busy, notice, unfinished, unread, edit, startOver, save, checkStored };
}
