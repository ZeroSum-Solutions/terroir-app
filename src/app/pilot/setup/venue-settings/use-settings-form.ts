"use client";

import { useRef, useState } from "react";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { outcomeUnknown, useAnswerGuard, useLeaveGuardWithWords } from "../setup-api";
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
type Problem = { refusal: string | null; unknown: boolean; version: number; /** The settings those saves changed. */ sent: Field[]; unread: boolean };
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
  /** What is running: a save, or a read of what is stored. */
  const [doing, setDoing] = useState<"saving" | "reading" | null>(null);
  const busy = doing !== null;
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The version the last save was confirmed as. */
  const [saved, setSaved] = useState<number | null>(null);
  const [clearedAt, setClearedAt] = useState(cleared);
  const working = useRef(false);
  const answerGuard = useAnswerGuard();

  // After a save, the person's own choices move on top of each newer version, whichever read brought it. A setting they
  // sent and then put back is their choice too, so a save that arrives after all can't quietly undo that.
  if (problem && draft && settings.settingsVersion > draft.from.settingsVersion) {
    const next = { ...valuesOf(settings), ...Object.fromEntries([...problem.sent, ...changedFields(draft.from, draft.values)].map((field) => [field, draft.values[field]])) };
    setDraft(changedFields(settings, next).length > 0 ? { from: settings, values: next } : null);
    setStep("edit");
  }

  const from = draft?.from ?? settings;
  const values = draft?.values ?? valuesOf(settings);
  const changes = changedFields(from, values);
  const unfinished = settings.canEdit && (busy || changes.length > 0);
  /** The last save is newer than anything read so far, so there is nothing true to show yet. */
  const unread = saved !== null && saved > settings.settingsVersion;
  /** A save without an answer can still be made. */
  const mayArrive = problem !== null && problem.unknown && settings.settingsVersion === problem.version;
  // The words name only what is on the page (the check step has no Undo button), and never say what a save without an answer did.
  const kept = mayArrive ? "You still have changes on this page." : "Your changes to these settings aren’t saved.";
  const held = useLeaveGuardWithWords(unfinished, doing === "saving" ? "Your settings are still being saved. Wait for the result, then leave."
    : doing === "reading" ? "What is saved now is still being read. Wait for it, then leave."
    : step === "check" ? `${kept} Press Save these settings and wait for the result, or press Keep editing and undo them there, then leave.`
    : `${kept} Save them, or press Undo my changes, then leave.`);

  /** Ends what was said about the last save, except that it can still arrive. */
  function moveOn(next: "edit" | "check") {
    setStep(next);
    setSaved(null);
    setProblem(mayArrive ? { ...problem, refusal: null } : null);
  }
  function edit(change: Partial<VenueSettingsValues>) {
    const next = { ...values, ...change };
    setDraft(changedFields(from, next).length > 0 || mayArrive ? { from, values: next } : null);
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
  async function work(what: "saving" | "reading", run: (here: () => boolean) => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setDoing(what);
    try { await run(answerGuard()); } finally {
      working.current = false;
      setDoing(null);
    }
  }
  /** Reads what is stored after a save that was not confirmed, and says what is known. */
  async function look(after: Problem, here: () => boolean) {
    setDoing("reading");
    const now = await refresh();
    if (here()) setProblem({ ...after, unread: now === null });
  }
  const save = () => work("saving", async (here) => {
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
      const earlier = problem?.unknown && problem.version === settingsVersion ? problem.sent : null;
      // "Nothing you entered was saved" is about this save only, and the earlier one may be what is stored.
      const silent = unknown || (earlier && sent.code === "VENUE_SETTINGS_STALE");
      const after = { refusal: silent ? null : sent.message, unknown: unknown || earlier !== null, version: settingsVersion, sent: [...earlier ?? [], ...changes], unread: false };
      if (sent.status === 401 || sent.status === 403) {
        setProblem(after.unknown ? { ...after, refusal: null } : null);
        onRefused(sent.message);
      } else await look(after, here);
      if (here()) setStep("edit");
    }
  });
  const checkStored = () => work("reading", async (here) => { if (problem) await look(problem, here); else await refresh(); });

  const notice = problem ? problemNotice(problem, settings) : saved === null ? null : savedNotice(saved, settings);
  return { step, moveOn, from, values, changes, busy, notice, unfinished, held, unread, edit, startOver, save, checkStored };
}
