"use client";

import { useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createRestaurantResultSchema, SETUP_PLACE_LIMIT, setupNameSchema, setupPlacesSchema } from "@/domains/setup/onboarding-contract";
import { CARD, INPUT, placeLines, readDraft, requestKeyFor, saveDraft, sendSetup, settleRequestKey, useAnswerGuard, useLeaveGuard, useOnClear } from "./setup-api";

type Draft = { businessName: string; venueName: string; places: string };
const EMPTY: Draft = { businessName: "", venueName: "", places: "" };

function storedDraft(account: string): Draft {
  try {
    const parsed: unknown = JSON.parse(readDraft(account, "create") ?? "null");
    if (parsed && typeof parsed === "object") {
      const value = parsed as Partial<Draft>;
      return { businessName: String(value.businessName ?? ""), venueName: String(value.venueName ?? ""), places: String(value.places ?? "") };
    }
  } catch { /* Start empty. */ }
  return EMPTY;
}

export function placesProblem(text: string): string | null {
  const names = placeLines(text);
  if (names.length > SETUP_PLACE_LIMIT) return `Name up to ${SETUP_PLACE_LIMIT} rooms here. You can add more later.`;
  if (!setupPlacesSchema.safeParse(names).success) {
    return names.some((name) => !setupNameSchema.safeParse(name).success)
      ? "A room name is too long or has characters that can't be saved."
      : "Two rooms have the same name.";
  }
  return null;
}

export function CreateRestaurantForm({ account, cleared, onCreated }: { account: string; cleared: number; onCreated: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => storedDraft(account));
  const answerGuard = useAnswerGuard();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const dirty = busy || draft.businessName !== "" || draft.venueName !== "" || draft.places !== "";
  // Typing is kept in this tab, so a link may leave. It is held only while the restaurant is being created,
  // or when this browser can't keep the typing.
  useLeaveGuard(dirty, () => {
    if (busy) { setMessage("Your restaurant is still being created. Wait for the result."); return true; }
    if (readDraft(account, "create") === JSON.stringify(draft)) return false;
    setMessage("This browser can't keep what you typed while you're away. Finish creating the restaurant, or clear the form, then leave.");
    return true;
  });

  function edit(change: Partial<Draft>) {
    const next = { ...draft, ...change };
    setDraft(next);
    saveDraft(account, "create", Object.values(next).every((value) => value === "") ? null : JSON.stringify(next));
  }

  useOnClear(cleared, () => { edit(EMPTY); setTried(false); setMessage(null); });

  const businessBad = !setupNameSchema.safeParse(draft.businessName).success;
  const venueBad = !setupNameSchema.safeParse(draft.venueName).success;
  const placesBad = placesProblem(draft.places);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (busy || businessBad || venueBad || placesBad) return;
    const body = { businessName: draft.businessName.trim(), venueName: draft.venueName.trim(), places: placeLines(draft.places) };
    setBusy(true);
    setMessage(null);
    const current = answerGuard();
    const sent = await sendSetup("/api/pilot/setup", createRestaurantResultSchema, { body: { requestKey: requestKeyFor(account, "create", body), ...body } });
    if (!current()) return;
    setBusy(false);
    settleRequestKey(account, "create", sent);
    if (sent.ok) {
      saveDraft(account, "create", null);
      setDraft(EMPTY);
      onCreated();
      return;
    }
    if (sent.code !== "SETUP_ALREADY_OWNS") { setMessage(sent.message); return; }
    // A restaurant made in another tab takes over the page on the re-read. The typing stays in case it does not.
    setMessage(`${sent.message} If it doesn't appear here in a moment, ask whoever set up your account to check its access.`);
    onCreated();
  }

  return (
    <form className={CARD} onSubmit={(event) => void submit(event)} noValidate>
      <p className="text-micro uppercase tracking-wide text-accent">Step 1 of 3</p>
      <h2 className="mt-xs font-serif text-subheading">Your restaurant</h2>
      <p className="mt-xs text-control text-ink-soft">You become its owner. You can rename the venue and add rooms later.</p>
      <label className="mt-md block text-control">Restaurant name
        <input className={INPUT} value={draft.businessName} maxLength={200} autoComplete="organization" aria-invalid={tried && businessBad} onChange={(event) => edit({ businessName: event.target.value })} />
      </label>
      <label className="mt-md block text-control">First venue
        <span className="block text-caption text-ink-soft">The dining room, bar or shop where the wine is kept. Use the restaurant name if there is only one.</span>
        <input className={INPUT} value={draft.venueName} maxLength={200} aria-invalid={tried && venueBad} onChange={(event) => edit({ venueName: event.target.value })} />
      </label>
      <label className="mt-md block text-control">Rooms where bottles are kept (optional)
        <span className="block text-caption text-ink-soft">One per line, such as Cellar, Bar fridge, Back store. Up to {SETUP_PLACE_LIMIT}.</span>
        <textarea className={`${INPUT} min-h-32 py-xs`} value={draft.places} aria-invalid={tried && !!placesBad} onChange={(event) => edit({ places: event.target.value })} />
      </label>
      {tried && (businessBad || venueBad) ? <p role="alert" className="mt-sm text-control text-risk-ink">Give the restaurant and the venue a name.</p> : null}
      {placesBad ? <p role="alert" className="mt-sm text-control text-risk-ink">{placesBad}</p> : null}
      {message ? <p role="alert" className="mt-sm text-control text-risk-ink">{message}</p> : null}
      <PressButton type="submit" tone="primary" size="lg" className="mt-lg" busy={busy}>{busy ? "Creating your restaurant…" : "Create my restaurant"}</PressButton>
    </form>
  );
}
