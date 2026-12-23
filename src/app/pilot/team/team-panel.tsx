"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { revokeResultSchema, setAccessResultSchema, type AccessRole, type TeamList } from "@/domains/setup/onboarding-contract";
import { CARD, INPUT, sendSetup, useAnswerGuard, useHeldReason, useLeaveGuardWithWords } from "../setup/setup-api";
import { AccessFields } from "./access-fields";
import { MemberRow, type MemberAction } from "./member-row";

const OUTCOME_TEXT = { granted: "Access given.", changed: "Access changed.", unchanged: "That person already had this access." } as const;
type Outcome = { ok: true; text: string } | { ok: false; text: string };

/**
 * One owner's team for one restaurant. After a change the buttons stay busy until the list has been read again
 * (`version` moves on); an answer that arrives after the account changed or the panel left is ignored.
 */
export function TeamPanel({ businessName, team, version, cleared, venueId: linked, onBusy, onChanged }: { businessName: string; team: TeamList; version: number; /** The venue a link named: the form starts there, or asks to choose when this restaurant has no such venue. */ venueId: string | null; /** Grows when the person asks to drop what they typed. A change on its way still holds the page. */ cleared: number; /** Told true from sending a change until the list has been read again, and false when the panel leaves. */ onBusy: (busy: boolean) => void; onChanged: () => void }) {
  const [sending, setSending] = useState(false);
  const [waitingFor, setWaitingFor] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "risk"; text: string } | null>(null);
  const [email, setEmail] = useState("");
  const [clearedAt, setClearedAt] = useState(cleared);
  if (clearedAt !== cleared) { setClearedAt(cleared); setEmail(""); }
  const [role, setRole] = useState<AccessRole>("server");
  const [venueId, setVenueId] = useState(linked !== null ? linked : team.venues[0]?.venueId ?? "");
  const listHeading = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);
  const latestVersion = useRef(version);
  useLayoutEffect(() => { latestVersion.current = version; }, [version]);
  const answerGuard = useAnswerGuard();
  const busy = sending || waitingFor === version;
  const held = useLeaveGuardWithWords(busy || email.trim() !== "", sending
    ? "A change to who has access is still being made. Wait for the result, then leave."
    : busy ? "Who has access is still being read again. Wait for the list, then leave."
    : "An email address is still on this form. Press Give access, or clear the address, then leave.");
  // A refusal comes from a button that may be far down a long list, so it is brought into view.
  const { reason: noticeLine, show } = useHeldReason();
  const refuse = (text: string) => { setNotice({ tone: "risk", text }); show(); };
  useLayoutEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy, onBusy]);
  // A chosen venue that has closed has to be chosen again, never swapped for another one.
  const chosenVenue = team.venues.some((venue) => venue.venueId === venueId) ? venueId : "";

  // Removing someone, or moving them between one venue and all of them, takes their row and the focus in it off the
  // page: move on to the list's heading.
  useEffect(() => {
    if (busy || !acted.current) return;
    acted.current = false;
    if (!document.activeElement || document.activeElement === document.body) listHeading.current?.focus();
  }, [busy]);

  async function perform(send: () => Promise<Outcome>): Promise<boolean> {
    if (busy) return false;
    setSending(true);
    setNotice(null);
    const current = answerGuard();
    const result = await send();
    if (!current()) return false;
    setSending(false);
    if (!result.ok) refuse(result.text);
    else { setNotice({ tone: "ok", text: result.text }); setWaitingFor(latestVersion.current); onChanged(); }
    return result.ok;
  }

  function setAccess(target: string, nextRole: AccessRole, nextVenue: string | null) {
    return perform(async () => {
      const sent = await sendSetup("/api/pilot/team", setAccessResultSchema, { body: { businessId: team.businessId, venueId: nextRole === "owner" ? null : nextVenue, email: target, role: nextRole } });
      return sent.ok ? { ok: true, text: OUTCOME_TEXT[sent.data.outcome] } : { ok: false, text: sent.message };
    });
  }

  async function onAction(action: MemberAction) {
    const done = await (action.kind === "change" ? setAccess(action.member.email ?? "", action.role, action.venueId) : revoke(action));
    acted.current = done;
    return done;
  }

  function revoke(action: MemberAction) {
    return perform(async () => {
      const sent = await sendSetup("/api/pilot/team/revoke", revokeResultSchema, { body: { businessId: team.businessId, grantId: action.member.grantId } });
      return sent.ok ? { ok: true, text: sent.data.outcome === "revoked" ? "Access removed." : "That access was already removed." } : { ok: false, text: sent.message };
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (email.trim() === "") { refuse("Enter the email address they sign in with."); return; }
    if (role !== "owner" && chosenVenue === "") { refuse("Choose the venue they work at."); return; }
    if (await setAccess(email.trim(), role, chosenVenue)) setEmail("");
  }

  return (
    <div className="grid gap-xl">
      <form className={`${CARD} grid gap-md`} onSubmit={(event) => void submit(event)} noValidate>
        <h2 className="font-serif text-subheading break-words">Give someone access to {businessName}</h2>
        <p className="text-control text-ink-soft">They need a Terroir account first. Enter the email address they sign in with.</p>
        <label className="block text-control">Email address
          <input className={INPUT} type="email" autoComplete="off" inputMode="email" maxLength={320} value={email} disabled={busy} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <AccessFields idPrefix="new-access" role={role} venueId={chosenVenue} venues={team.venues} disabled={busy}
          onChange={(change) => { if (change.role) setRole(change.role); if (change.venueId) setVenueId(change.venueId); }} />
        {held}
        <div><PressButton type="submit" tone="primary" busy={busy}>Give access</PressButton></div>
      </form>
      {notice ? <p ref={noticeLine} role={notice.tone === "risk" ? "alert" : "status"} className={`text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ready-ink"}`}>{notice.text}</p> : null}
      <section aria-labelledby="team-list">
        <h2 id="team-list" ref={listHeading} tabIndex={-1} className="focus-ring font-serif text-subheading break-words">Who has access to {businessName}</h2>
        <ul className="mt-sm border-t border-rule">
          {team.members.map((member) => <MemberRow key={member.grantId} member={member} venues={team.venues} busy={busy} onAction={onAction} />)}
        </ul>
      </section>
    </div>
  );
}
