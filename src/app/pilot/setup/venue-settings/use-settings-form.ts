"use client";

import { useEffect, useRef, useState } from "react";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { outcomeUnknown, useAnswerGuard, useLeaveGuard } from "../setup-api";
import { clearPending, keepPending, readPending, type PendingSave } from "./pending-save";
import { sendSave } from "./settings-api";
import { changedFields, ownChanges, valuesOf } from "./settings-words";

/** `stored` also shows what is saved now, beside the person's own choices. */
export type Notice = { tone: "ok" | "risk"; text: string; stored?: boolean };
export type FormProps = {
  /** The newest settings the page has. The page owns them; this form never keeps a copy of its own. */
  settings: VenueSettingsView;
  /** Reads them again. Null when they could not be read, or the page has moved on. */
  refresh: () => Promise<VenueSettingsView | null>;
  /** Gives back what the page shows now, which is newer than this save when it was answered late. */
  onSaved: (settings: VenueSettingsView) => VenueSettingsView;
  onSignedOut: () => void;
};
/**
 * edit, check: ordinary work. unconfirmed: a save was sent and nobody knows if it was made; it can only be sent again
 * as it was, or looked for in what is stored. unread: the save was answered, but what is stored now could not be read.
 */
type Step = "edit" | "check" | "unconfirmed" | "unread";
/** What the person has chosen, and the stored settings they chose it from. A save names that version. */
type Draft = { from: VenueSettingsView; values: VenueSettingsValues };

const savedNotice = (saved: { settingsVersion: number }, now: VenueSettingsView): Notice => ({
  tone: "ok",
  text: now.settingsVersion === saved.settingsVersion ? "Saved." : "Your earlier save went through, and the settings have changed since. This is what is saved now.",
});

export function useSettingsForm({ settings, refresh, onSaved, onSignedOut }: FormProps) {
  const account = settings.accountId;
  const [pending, setPending] = useState<PendingSave | null>(() => settings.canEdit ? readPending(account, settings) : null);
  const [step, setStep] = useState<Step>(pending ? "unconfirmed" : "edit");
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The person's own choices from a refused save, until they can be put beside what is stored now. */
  const [carried, setCarried] = useState<Partial<VenueSettingsValues>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const working = useRef(false);
  const answerGuard = useAnswerGuard();

  const from = draft?.from ?? settings;
  const values = draft?.values ?? valuesOf(settings);
  const changes = changedFields(from, values);
  // An unanswered save is kept until it is certain, so it is still here after leaving, and it holds nobody on this page.
  // Only closing the tab would lose it.
  const unfinished = settings.canEdit && (busy || (pending === null && (changes.length > 0 || Object.keys(carried).length > 0)));
  useLeaveGuard(unfinished, unfinished || (settings.canEdit && pending !== null));
  // Someone who may no longer change these has nothing to send again.
  useEffect(() => {
    if (settings.canEdit) return;
    const left = readPending(account, settings);
    if (left) clearPending(account, left);
  }, [account, settings]);

  function edit(change: Partial<VenueSettingsValues>) {
    const next = { ...values, ...change };
    setDraft(changedFields(from, next).length > 0 ? { from, values: next } : null);
    setNotice(null);
  }
  function go(next: Step) {
    setStep(next);
    setNotice(null);
  }
  function startOver() {
    setDraft(null);
    go("edit");
  }
  /** Puts the person's own choices on top of newer stored settings. False when they are all stored already. */
  function rebase(own: Partial<VenueSettingsValues>, onto: VenueSettingsView): boolean {
    const next = { ...valuesOf(onto), ...own };
    const differs = changedFields(onto, next).length > 0;
    setDraft(differs ? { from: onto, values: next } : null);
    setCarried({});
    setStep("edit");
    return differs;
  }

  /** One send or check at a time. The work stops touching the page once the page or the session has moved on. */
  async function work(run: (here: () => boolean) => Promise<void>) {
    if (working.current) return;
    working.current = true;
    const here = answerGuard();
    setBusy(true);
    setNotice(null);
    await run(here);
    working.current = false;
    if (here()) setBusy(false);
  }

  const send = (save: PendingSave) => work(async (here) => {
    // Kept before it is sent, so a page that closes now still has the exact request.
    keepPending(account, save);
    setPending(save);
    const sent = await sendSave(save);
    if (!outcomeUnknown(sent)) clearPending(account, save);
    if (!here()) return;
    if (!sent.ok && outcomeUnknown(sent)) {
      setStep("unconfirmed");
      setNotice({ tone: "risk", text: sent.message });
      if (sent.status === 401) onSignedOut();
      return;
    }
    setPending(null);
    if (sent.ok && !sent.data.replayed) {
      const now = onSaved({ ...settings, ...valuesOf(sent.data), settingsVersion: sent.data.settingsVersion });
      startOver();
      setNotice(savedNotice(sent.data, now));
      return;
    }
    // A repeated answer says what an earlier save did, and a refusal says something else is stored. Neither is the
    // current state, so that is read before anything is shown as saved now.
    const own = sent.ok ? {} : ownChanges(save.base, save.request.settings);
    setDraft(null);
    setCarried(own);
    const now = await refresh();
    if (!here()) return;
    if (!now) {
      setStep("unread");
      setNotice({ tone: "risk", text: sent.ok ? "Your earlier save went through, but we can’t show what is saved now." : `${sent.message} We can’t show what is saved now.` });
      return;
    }
    rebase(own, now);
    if (!sent.ok) setNotice({ tone: "risk", text: sent.message, stored: sent.status === 409 });
    else setNotice(savedNotice(sent.data, now));
  });

  function save() {
    if (changes.length === 0) return;
    const { businessId, venueId, settingsVersion } = from;
    void send({ request: { requestKey: crypto.randomUUID(), businessId, venueId, expectedVersion: settingsVersion, settings: values }, base: valuesOf(from) });
  }
  function sendAgain() {
    if (pending) void send(pending);
  }

  /**
   * Looks for an unanswered save in what is stored. A save names the version it was made from, so it can still arrive
   * while that version is the stored one, and it is kept. Once a newer one is stored, it was made or never will be.
   */
  const checkStored = () => work(async (here) => {
    if (!pending) return;
    const now = await refresh();
    if (!here()) return;
    if (!now) { setNotice({ tone: "risk", text: "We can’t show what is saved now. Check the connection and try again." }); return; }
    if (now.settingsVersion <= pending.request.expectedVersion) {
      setNotice({ tone: "risk", text: "That save isn’t there yet, but it may still go through. Send the same save again to be sure." });
      return;
    }
    clearPending(account, pending);
    setPending(null);
    if (!rebase(ownChanges(pending.base, pending.request.settings), now)) setNotice({ tone: "ok", text: "Your choices are saved." });
    else setNotice({ tone: "risk", text: "These settings changed after you sent that save.", stored: true });
  });
  const readAgain = () => work(async (here) => {
    const now = await refresh();
    if (!here()) return;
    if (!now) { setNotice({ tone: "risk", text: "We still can’t show what is saved now. Check the connection and try again." }); return; }
    const differs = rebase(carried, now);
    setNotice(differs ? { tone: "risk", text: "Your changes are not saved.", stored: true } : { tone: "ok", text: "This is what is saved now." });
  });

  return { step, go, from, values, changes, busy, notice, pending, unfinished, edit, startOver, save, sendAgain, checkStored, readAgain };
}
