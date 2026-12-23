"use client";

import { useRef, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SETUP_VENUE_LIMIT, setupNameSchema, venueResultSchema, type SetupStatus } from "@/domains/setup/onboarding-contract";
import { placesProblem } from "./create-restaurant-form";
import { INPUT, placeLines, requestKeyFor, sendSetup, settleRequestKey, useAnswerGuard, useLeaveGuardWithWords, useOnClear } from "./setup-api";

type Venue = SetupStatus["owned"][number]["venues"][number];

/**
 * Rename the chosen venue and add rooms to it. Existing rooms are never removed here. The name field shows the saved
 * name until someone types in it, so a rename made elsewhere shows up on the next read instead of being sent back.
 */
export function VenueEditor({ businessId, venue, cleared, onSaved }: { businessId: string; venue: Venue; cleared: number; onSaved: () => void }) {
  const [edited, setEdited] = useState<string | null>(null);
  const [rooms, setRooms] = useState("");
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "risk"; text: string } | null>(null);
  const answerGuard = useAnswerGuard();
  const name = edited ?? venue.venueName;
  const renamed = name.trim() !== venue.venueName;
  const held = useLeaveGuardWithWords(busy || renamed || rooms.trim() !== "", busy
    ? "Your changes are still being saved. Wait for the result, then leave."
    : "There are venue changes on this form. Press Save venue changes, or put the name and rooms back as they were, then leave.");
  useOnClear(cleared, () => { setEdited(null); setRooms(""); setTried(false); setMessage(null); });
  const roomsBad = placesProblem(rooms);
  const nameBad = !setupNameSchema.safeParse(name).success;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (busy || nameBad || roomsBad || (!renamed && placeLines(rooms).length === 0)) return;
    setBusy(true);
    setMessage(null);
    const current = answerGuard();
    const sent = await sendSetup("/api/pilot/setup/venues", venueResultSchema, {
      body: { action: "update", businessId, venueId: venue.venueId, venueName: renamed ? name.trim() : null, places: placeLines(rooms) },
    });
    if (!current()) return;
    setBusy(false);
    if (!sent.ok) { setMessage({ tone: "risk", text: sent.message }); return; }
    setRooms("");
    setEdited(null);
    setTried(false);
    setMessage({ tone: "ok", text: "Saved." });
    onSaved();
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-sm">
      <label className="block text-control">Venue name<input className={INPUT} value={name} maxLength={200} aria-invalid={nameBad} disabled={busy} onChange={(event) => setEdited(event.target.value)} /></label>
      {tried && nameBad ? <p role="alert" className="text-control text-risk-ink">Give the venue a name.</p> : null}
      <div className="text-control">
        <p>Rooms</p>
        {venue.places.length > 0
          ? <ul className="mt-2xs flex flex-wrap gap-xs">{venue.places.map((place) => <li key={place} className="rounded-pill border border-rule px-sm py-3xs text-caption">{place}</li>)}</ul>
          : <p className="text-ink-soft">No rooms yet. Bottles are kept under the venue until you add one.</p>}
      </div>
      <label className="block text-control">Add rooms<span className="block text-caption text-ink-soft">One per line</span>
        <textarea className={`${INPUT} min-h-24 py-xs`} value={rooms} aria-invalid={!!roomsBad} disabled={busy} onChange={(event) => setRooms(event.target.value)} />
      </label>
      {roomsBad ? <p role="alert" className="text-control text-risk-ink">{roomsBad}</p> : null}
      {message ? <p role={message.tone === "risk" ? "alert" : "status"} className={`text-control ${message.tone === "risk" ? "text-risk-ink" : "text-ready-ink"}`}>{message.text}</p> : null}
      {held}
      <div><PressButton type="submit" busy={busy} disabled={!renamed && placeLines(rooms).length === 0}>Save venue changes</PressButton></div>
    </form>
  );
}

export function AddVenueForm({ account, businessId, venueCount, cleared, onAdded }: { account: string; businessId: string; venueCount: number; cleared: number; onAdded: (venueId: string) => void }) {
  const [name, setName] = useState("");
  const [rooms, setRooms] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const answerGuard = useAnswerGuard();
  // Another tab can add the last venue while this one is typed in. What was typed is then shown to be copied or discarded.
  const full = venueCount >= SETUP_VENUE_LIMIT;
  const typed = name.trim() !== "" || rooms.trim() !== "", limit = useRef<HTMLParagraphElement>(null);
  const clear = () => { setName(""); setRooms(""); setMessage(null); };
  const held = useLeaveGuardWithWords(busy || typed, busy
    ? "This venue is still being added. Wait for the result, then leave."
    : full ? "The new venue you typed can’t be added now. Copy what you need, press Discard this new venue, then leave."
    : "A new venue is still on this form. Press Add this venue, or clear its name and rooms, then leave.");
  useOnClear(cleared, clear);
  const roomsBad = placesProblem(rooms);
  if (full) return (
    <div className="grid gap-sm">
      <p ref={limit} tabIndex={-1} className="focus-ring text-control text-ink-soft">This restaurant has {SETUP_VENUE_LIMIT} venues, the most allowed here.</p>
      {typed ? <>
        <p className="text-control">This is the new venue you typed:</p>
        <p className="whitespace-pre-wrap break-words text-control">{[name.trim(), rooms.trim()].filter(Boolean).join("\n")}</p>
        <div><PressButton disabled={busy} onClick={() => { clear(); limit.current?.focus(); }}>Discard this new venue</PressButton></div>
      </> : null}
      {message ? <p role="alert" className="text-control text-risk-ink">{message}</p> : null}
      {held}
    </div>
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || roomsBad) return;
    if (!setupNameSchema.safeParse(name).success) { setMessage("Give the venue a name."); return; }
    const body = { action: "add" as const, businessId, venueName: name.trim(), places: placeLines(rooms) };
    setBusy(true);
    setMessage(null);
    const slot = `venue:${businessId}`;
    const current = answerGuard();
    const sent = await sendSetup("/api/pilot/setup/venues", venueResultSchema, { body: { ...body, requestKey: requestKeyFor(account, slot, body) } });
    if (!current()) return;
    setBusy(false);
    settleRequestKey(account, slot, sent);
    if (!sent.ok) { setMessage(sent.message); return; }
    setName("");
    setRooms("");
    onAdded(sent.data.venueId);
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-sm">
      <label className="block text-control">New venue name<input className={INPUT} value={name} maxLength={200} disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
      <label className="block text-control">Its rooms (optional)<span className="block text-caption text-ink-soft">One per line</span>
        <textarea className={`${INPUT} min-h-24 py-xs`} value={rooms} aria-invalid={!!roomsBad} disabled={busy} onChange={(event) => setRooms(event.target.value)} />
      </label>
      {roomsBad ? <p role="alert" className="text-control text-risk-ink">{roomsBad}</p> : null}
      {message ? <p role="alert" className="text-control text-risk-ink">{message}</p> : null}
      {held}
      <div><PressButton type="submit" busy={busy}>Add this venue</PressButton></div>
    </form>
  );
}
