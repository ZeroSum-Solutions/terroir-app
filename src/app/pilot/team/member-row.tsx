"use client";

import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { accessRoleSchema, ROLE_LABELS, type AccessRole, type TeamList, type TeamMember } from "@/domains/setup/onboarding-contract";
import { readingTime } from "@/domains/setup/reading-time";
import { useLeaveGuard, useOnClear, useUnfinished } from "../setup/setup-api";
import { AccessFields } from "./access-fields";

export type MemberAction =
  | { kind: "change"; member: TeamMember; role: AccessRole; venueId: string | null }
  | { kind: "revoke"; member: TeamMember };

type Mode = "view" | "change" | "remove";

export function MemberRow({ member, venues, busy, cleared, onAction }: {
  member: TeamMember;
  venues: TeamList["venues"];
  busy: boolean;
  cleared: number;
  onAction: (action: MemberAction) => Promise<boolean>;
}) {
  const [opened, setOpened] = useState<Mode>("view");
  const [role, setRole] = useState<AccessRole>("server");
  const [venueId, setVenueId] = useState("");
  /** What "Change access" opened with. A choice that differs is unfinished until it is saved or cancelled. */
  const [start, setStart] = useState({ role, venueId });
  const returnTo = useRef<Mode | null>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const where = member.scope === "business" ? "All venues" : member.venueName ?? "A venue";
  const who = member.email ?? "An account without an email address";
  // A venue access stays at its venue; one at a closed venue can only be removed.
  const venueOpen = member.scope === "business" || venues.some((venue) => venue.venueId === member.venueId);
  const canEdit = !member.self && member.email !== null && venueOpen;

  // A venue can close while the form is open. Its own access can then only be removed, so the form closes; a chosen
  // venue that is no longer offered has to be chosen again. Neither is ever swapped for another venue.
  if (opened === "change" && !canEdit) setOpened("view");
  const mode: Mode = opened === "change" && !canEdit ? "view" : opened;
  const chosenVenue = member.scope === "venue" ? (venueOpen ? member.venueId ?? "" : "") : venues.some((venue) => venue.venueId === venueId) ? venueId : "";

  const changed = mode === "change" && (role !== start.role || (role !== "owner" && venueId !== start.venueId));
  useLeaveGuard(changed);
  useUnfinished(changed, changed);
  useOnClear(cleared, () => setOpened("view"));

  // Focus follows the inline form: into it when it opens, back to the button that opened it when it closes. After a
  // save that button stays disabled until the list is read again, so the return waits for it, and gives way to a
  // control the person has moved to since.
  useEffect(() => { if (mode !== "view") group.current?.focus(); }, [mode]);
  useEffect(() => {
    if (mode !== "view" || busy) return;
    const from = returnTo.current;
    returnTo.current = null;
    if (!from || (document.activeElement && document.activeElement !== document.body)) return;
    ((from === "change" ? changeButton.current : null) ?? removeButton.current)?.focus();
  }, [mode, busy]);

  function setMode(next: Mode) {
    if (next !== "view") returnTo.current = next;
    setOpened(next);
  }

  /** Opens "Change access" from what the person has now, never from an earlier, unsaved choice. */
  function startChange() {
    const current = accessRoleSchema.safeParse(member.role);
    const next = { role: current.success ? current.data : "server" as const, venueId: venues[0]?.venueId ?? "" };
    setStart(next);
    setRole(next.role);
    setVenueId(next.venueId);
    setMode("change");
  }

  async function act(action: MemberAction) {
    if (await onAction(action)) setMode("view");
  }

  return (
    <li className="grid gap-sm border-b border-rule py-md">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="min-w-0 text-control">
          <p className="break-words font-medium">{who}{member.self ? " (you)" : ""}</p>
          <p className="text-ink-soft">{ROLE_LABELS[member.role]} · {where}</p>
          <p className="text-caption text-ink-soft">Since {readingTime(member.grantedAt).replace(/^(Today|Yesterday),/, (word) => word.toLowerCase())}{member.disabled ? " · This account is turned off" : ""}</p>
        </div>
        {mode === "view" && !member.self ? (
          <div className="flex flex-wrap gap-xs">
            {canEdit ? <PressButton ref={changeButton} size="sm" disabled={busy} aria-label={`Change access for ${who}`} onClick={startChange}>Change access</PressButton> : null}
            <PressButton ref={removeButton} size="sm" disabled={busy} aria-label={`Remove access for ${who}`} onClick={() => setMode("remove")}>Remove access</PressButton>
          </div>
        ) : null}
      </div>
      {!venueOpen && !member.self ? <p className="text-caption text-ink-soft">This venue is closed, so this access can only be removed.</p> : null}
      {mode === "change" ? (
        <div ref={group} tabIndex={-1} role="group" aria-label={`Change access for ${who}`} className="grid gap-sm rounded-card border border-rule p-md focus-ring">
          {member.role === "custom" ? <p className="text-caption text-ink-soft">This access was set up another way. Saving replaces it with the role you choose here.</p> : null}
          <AccessFields idPrefix={`member-${member.grantId}`} role={role} venueId={chosenVenue} venues={venues} disabled={busy}
            fixedVenue={member.scope === "venue" ? where : undefined}
            onChange={(change) => { if (change.role) setRole(change.role); if (change.venueId) setVenueId(change.venueId); }} />
          <div className="flex flex-wrap gap-xs">
            <PressButton tone="primary" busy={busy} disabled={role !== "owner" && chosenVenue === ""} onClick={() => void act({ kind: "change", member, role, venueId: role === "owner" ? null : chosenVenue })}>Save access</PressButton>
            <PressButton disabled={busy} onClick={() => setMode("view")}>Keep as it is</PressButton>
          </div>
        </div>
      ) : null}
      {mode === "remove" ? (
        <div ref={group} tabIndex={-1} role="group" aria-label={`Remove access for ${who}`} className="grid gap-sm rounded-card border border-risk-ink bg-risk-wash p-md focus-ring">
          <p className="text-control">{who} loses this access: {ROLE_LABELS[member.role]} · {where}. You can give them access again later.</p>
          <div className="flex flex-wrap gap-xs">
            <PressButton tone="danger" busy={busy} onClick={() => void act({ kind: "revoke", member })}>Yes, remove access</PressButton>
            <PressButton disabled={busy} onClick={() => setMode("view")}>Keep access</PressButton>
          </div>
        </div>
      ) : null}
    </li>
  );
}
