"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { accessRoleSchema, ROLE_LABELS, type AccessRole, type TeamList, type TeamMember } from "@/domains/setup/onboarding-contract";
import { readingTime } from "@/domains/setup/reading-time";
import { AccessFields } from "./access-fields";

export type MemberAction =
  | { kind: "change"; member: TeamMember; role: AccessRole; venueId: string | null }
  | { kind: "revoke"; member: TeamMember };

export function MemberRow({ member, venues, busy, onAction }: {
  member: TeamMember;
  venues: TeamList["venues"];
  busy: boolean;
  onAction: (action: MemberAction) => Promise<boolean>;
}) {
  const current = accessRoleSchema.safeParse(member.role);
  const [mode, setMode] = useState<"view" | "change" | "remove">("view");
  const [role, setRole] = useState<AccessRole>(current.success ? current.data : "server");
  const [venueId, setVenueId] = useState(member.venueId ?? venues[0]?.venueId ?? "");
  const where = member.scope === "business" ? "All venues" : member.venueName ?? "A venue";
  const who = member.email ?? "An account without an email address";
  const canEdit = !member.self && member.email !== null;

  async function act(action: MemberAction) {
    if (await onAction(action)) setMode("view");
  }

  return (
    <li className="grid gap-sm border-b border-rule py-md">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="min-w-0 text-control">
          <p className="break-words font-medium">{who}{member.self ? " (you)" : ""}</p>
          <p className="text-ink-soft">{ROLE_LABELS[member.role]} · {where}</p>
          <p className="text-caption text-ink-soft">Since {readingTime(member.grantedAt)}{member.disabled ? " · This account is turned off" : ""}</p>
        </div>
        {mode === "view" && !member.self ? (
          <div className="flex flex-wrap gap-xs">
            {canEdit ? <PressButton size="sm" disabled={busy} onClick={() => setMode("change")}>Change access</PressButton> : null}
            <PressButton size="sm" tone="danger" disabled={busy} onClick={() => setMode("remove")}>Remove access</PressButton>
          </div>
        ) : null}
      </div>
      {member.role === "custom" && mode === "view" ? <p className="text-caption text-ink-soft">This access was set up another way. Changing it here replaces it with one of the roles below.</p> : null}
      {mode === "change" ? (
        <div className="grid gap-sm rounded-card border border-rule p-md">
          <AccessFields idPrefix={`member-${member.grantId}`} role={role} venueId={venueId} venues={venues} disabled={busy}
            onChange={(change) => { if (change.role) setRole(change.role); if (change.venueId) setVenueId(change.venueId); }} />
          <div className="flex flex-wrap gap-xs">
            <PressButton tone="primary" busy={busy} disabled={role !== "owner" && venueId === ""} onClick={() => void act({ kind: "change", member, role, venueId: role === "owner" ? null : venueId })}>Save access</PressButton>
            <PressButton disabled={busy} onClick={() => setMode("view")}>Keep as it is</PressButton>
          </div>
        </div>
      ) : null}
      {mode === "remove" ? (
        <div role="group" aria-label={`Remove access for ${who}`} className="grid gap-sm rounded-card border border-risk-ink bg-risk-wash p-md">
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
