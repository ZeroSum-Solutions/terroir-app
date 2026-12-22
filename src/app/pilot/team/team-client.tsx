"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { revokeResultSchema, setAccessResultSchema, setupStatusSchema, teamListSchema, type AccessRole, type TeamList } from "@/domains/setup/onboarding-contract";
import { CARD, INPUT, PRIMARY_LINK, sendSetup, useLeaveGuard, useSessionRevision } from "../setup/setup-api";
import { AccessFields } from "./access-fields";
import { MemberRow, type MemberAction } from "./member-row";

type Load =
  | { kind: "loading" } | { kind: "signed-out" } | { kind: "no-restaurant" }
  | { kind: "unavailable"; message: string }
  | { kind: "ready"; businessName: string; team: TeamList; session: number };

const OUTCOME_TEXT = { granted: "Access given.", changed: "Access changed.", unchanged: "That person already had this access." } as const;

export function TeamClient() {
  const session = useSessionRevision();
  const [reload, setReload] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "risk"; text: string } | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AccessRole>("server");
  const [venueId, setVenueId] = useState("");
  useLeaveGuard(busy || email.trim() !== "");

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const status = await sendSetup("/api/pilot/setup", setupStatusSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!status.ok) { setLoad(status.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: status.message }); return; }
      const business = status.data.owned[0];
      if (!business) { setLoad({ kind: "no-restaurant" }); return; }
      const team = await sendSetup(`/api/pilot/team?businessId=${encodeURIComponent(business.businessId)}`, teamListSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!team.ok) { setLoad(team.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: team.message }); return; }
      setLoad({ kind: "ready", businessName: business.businessName, team: team.data, session: session.changes });
      setBusy(false);
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, reload]);

  if (load.kind === "loading" || (load.kind === "ready" && load.session !== session.changes)) return <p role="status" className="text-control text-ink-soft">Loading your team…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in to manage your team. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return <p role="alert" className="text-control text-risk-ink">{load.message} Reload the page to try again.</p>;
  if (load.kind === "no-restaurant") {
    return (
      <section className={CARD}>
        <p className="text-control">Only a restaurant&apos;s owner manages who has access. If you run a restaurant, set it up first.</p>
        <Link href="/pilot/setup" className={`mt-md ${PRIMARY_LINK}`}>Set up your restaurant</Link>
      </section>
    );
  }
  const { team } = load;
  const chosenVenue = team.venues.some((venue) => venue.venueId === venueId) ? venueId : team.venues[0]?.venueId ?? "";

  /** Sends one change, then keeps the buttons busy until the list has been read again. */
  async function perform(send: () => Promise<{ ok: true; text: string } | { ok: false; text: string }>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    const result = await send();
    setNotice({ tone: result.ok ? "ok" : "risk", text: result.text });
    if (result.ok) setReload((value) => value + 1);
    else setBusy(false);
    return result.ok;
  }

  function setAccess(target: string, nextRole: AccessRole, nextVenue: string | null) {
    return perform(async () => {
      const sent = await sendSetup("/api/pilot/team", setAccessResultSchema, { body: { businessId: team.businessId, venueId: nextRole === "owner" ? null : nextVenue, email: target, role: nextRole } });
      return sent.ok ? { ok: true, text: OUTCOME_TEXT[sent.data.outcome] } : { ok: false, text: sent.message };
    });
  }

  function onAction(action: MemberAction) {
    if (action.kind === "change") return setAccess(action.member.email ?? "", action.role, action.venueId);
    return perform(async () => {
      const sent = await sendSetup("/api/pilot/team/revoke", revokeResultSchema, { body: { businessId: team.businessId, grantId: action.member.grantId } });
      return sent.ok ? { ok: true, text: sent.data.outcome === "revoked" ? "Access removed." : "That access was already removed." } : { ok: false, text: sent.message };
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (email.trim() === "") { setNotice({ tone: "risk", text: "Enter the email address they sign in with." }); return; }
    if (await setAccess(email.trim(), role, chosenVenue)) setEmail("");
  }

  return (
    <div className="grid gap-xl">
      <form className={`${CARD} grid gap-md`} onSubmit={(event) => void submit(event)} noValidate>
        <h2 className="font-serif text-subheading">Give someone access</h2>
        <p className="text-control text-ink-soft">They need a Terroir account first. Enter the email address they sign in with.</p>
        <label className="block text-control">Email address
          <input className={INPUT} type="email" autoComplete="off" inputMode="email" maxLength={320} value={email} disabled={busy} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <AccessFields idPrefix="new-access" role={role} venueId={chosenVenue} venues={team.venues} disabled={busy}
          onChange={(change) => { if (change.role) setRole(change.role); if (change.venueId) setVenueId(change.venueId); }} />
        <div><PressButton type="submit" tone="primary" busy={busy}>Give access</PressButton></div>
      </form>
      {notice ? <p role={notice.tone === "risk" ? "alert" : "status"} className={`text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ready-ink"}`}>{notice.text}</p> : null}
      <section aria-labelledby="team-list">
        <h2 id="team-list" className="font-serif text-subheading">Who has access to {load.businessName}</h2>
        <ul className="mt-sm border-t border-rule">
          {team.members.map((member) => <MemberRow key={member.grantId} member={member} venues={team.venues} busy={busy} onAction={onAction} />)}
        </ul>
      </section>
    </div>
  );
}
