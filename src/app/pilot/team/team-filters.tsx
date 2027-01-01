"use client";

import { Check, X } from "lucide-react";
import { useId, type RefObject } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { ROLE_LABELS, type MemberRole, type TeamList, type TeamMember } from "@/domains/setup/onboarding-contract";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";

export const TEAM_FILTER_MIN_MEMBERS = 4;
export const BUSINESS_SCOPE_FILTER = "__business__";

export type TeamRoleFilter = "all" | MemberRole;
export type IndexedTeamMember = { member: TeamMember; haystack: string };
export type TeamRoleCounts = Record<TeamRoleFilter, number>;
export type TeamVenueOption = { value: string; label: string; count: number };

const STANDARD_ROLES: readonly MemberRole[] = ["owner", "manager", "receiver", "server"];

/** Normalizes to NFC and strips combining marks on Latin letters only so equivalent non-Latin spellings match without collapsing distinct scripts. */
export function foldTeamText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\p{Script=Latin}\p{Mn}*/gu, (segment) => segment.normalize("NFD").replace(/\p{Mn}+/gu, ""))
    .toLowerCase();
}

function searchTerms(query: string): string[] {
  return foldTeamText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Precomputes folded search haystacks once per team list read. */
export function indexTeamMembers(members: readonly TeamMember[]): IndexedTeamMember[] {
  return members.map((member) => {
    const where = member.scope === "business" ? "All venues" : member.venueName ?? "A venue";
    const who = member.email ?? "An account without an email address";
    const disabled = member.disabled ? "This account is turned off disabled" : "";
    return {
      member,
      haystack: foldTeamText(`${who} ${ROLE_LABELS[member.role]} ${member.role} ${where} ${disabled}`),
    };
  });
}

export function matchTeamSearch(indexed: readonly IndexedTeamMember[], query: string): IndexedTeamMember[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((item) => terms.every((term) => item.haystack.includes(term)));
}

export function matchesVenueFilter(member: TeamMember, venueFilter: string): boolean {
  if (!venueFilter) return true;
  if (venueFilter === BUSINESS_SCOPE_FILTER) return member.scope === "business";
  return member.scope === "venue" && member.venueId === venueFilter;
}

/** Cross-filtered role counts against active search and venue filters. */
export function countTeamRoles(
  searchMatched: readonly IndexedTeamMember[],
  venueFilter: string,
): TeamRoleCounts {
  const counts: TeamRoleCounts = { all: 0, owner: 0, manager: 0, receiver: 0, server: 0, custom: 0 };
  for (const { member } of searchMatched) {
    if (!matchesVenueFilter(member, venueFilter)) continue;
    counts.all += 1;
    counts[member.role] += 1;
  }
  return counts;
}

/** Builds venue scope filter options with cross-filtered counts against active search and role filters. */
export function buildTeamVenueOptions(
  venues: TeamList["venues"],
  allMembers: readonly TeamMember[],
  searchMatched: readonly IndexedTeamMember[],
  roleFilter: TeamRoleFilter,
): TeamVenueOption[] {
  const byRole = searchMatched.filter(({ member }) => roleFilter === "all" || member.role === roleFilter);
  const businessCount = byRole.filter(({ member }) => member.scope === "business").length;
  const venueCounts = new Map<string, number>();
  for (const { member } of byRole) {
    if (member.scope === "venue" && member.venueId) {
      venueCounts.set(member.venueId, (venueCounts.get(member.venueId) ?? 0) + 1);
    }
  }
  const seen = new Set<string>();
  const options: TeamVenueOption[] = [];
  if (allMembers.some((member) => member.scope === "business")) {
    options.push({ value: BUSINESS_SCOPE_FILTER, label: "All venues (business-wide)", count: businessCount });
  }
  for (const venue of venues) {
    seen.add(venue.venueId);
    options.push({ value: venue.venueId, label: venue.venueName, count: venueCounts.get(venue.venueId) ?? 0 });
  }
  for (const member of allMembers) {
    if (member.scope === "venue" && member.venueId && !seen.has(member.venueId)) {
      seen.add(member.venueId);
      options.push({
        value: member.venueId,
        label: member.venueName ?? "Closed venue",
        count: venueCounts.get(member.venueId) ?? 0,
      });
    }
  }
  return options;
}

const chipClass = (active: boolean) => cn(
  "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4"
    : "border-edge bg-surface text-ink hover:border-ink",
);

type Props = {
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  roleFilter: TeamRoleFilter;
  onRoleFilter: (value: TeamRoleFilter) => void;
  roleCounts: TeamRoleCounts;
  showCustomRole: boolean;
  venueFilter: string;
  onVenueFilter: (value: string) => void;
  venueOptions: readonly TeamVenueOption[];
  hasFilters: boolean;
  onClearFilters: () => void;
  hasMatches: boolean;
};

/** Search input, role filter chips, and venue scope filter for larger restaurant teams. */
export function TeamFilters({
  searchRef,
  query,
  onQuery,
  onClearQuery,
  roleFilter,
  onRoleFilter,
  roleCounts,
  showCustomRole,
  venueFilter,
  onVenueFilter,
  venueOptions,
  hasFilters,
  onClearFilters,
  hasMatches,
}: Props) {
  const searchId = useId();
  const venueId = useId();
  const roles: readonly TeamRoleFilter[] = showCustomRole ? ["all", ...STANDARD_ROLES, "custom"] : ["all", ...STANDARD_ROLES];
  const showVenueSelect = venueOptions.length > 1 || venueFilter !== "";

  return (
    <div className="mt-sm grid gap-sm">
      <div className={cn("grid gap-sm", showVenueSelect ? "sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : "")}>
        <div className="grid gap-xs">
          <label htmlFor={searchId} className="text-control font-medium">Find someone</label>
          <div className="relative">
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              maxLength={200}
              autoComplete="off"
              enterKeyHint="search"
              placeholder="Email, role or venue"
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              className={cn(INPUT, "mt-0 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear team search"
                onClick={onClearQuery}
                className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
              >
                <X size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
        {showVenueSelect ? (
          <div className="grid gap-xs">
            <label htmlFor={venueId} className="text-control font-medium">Venue scope</label>
            <SelectField id={venueId} className={cn(INPUT, "mt-0")} value={venueFilter} onChange={(event) => onVenueFilter(event.target.value)}>
              <option value="">Every venue</option>
              {venueOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label} ({option.count})
                </option>
              ))}
            </SelectField>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div role="group" aria-label="Filter team by role" className="flex flex-wrap gap-xs">
          {roles.map((option) => {
            const active = roleFilter === option;
            const label = option === "all" ? "All" : ROLE_LABELS[option];
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => onRoleFilter(option)}
                className={chipClass(active)}
              >
                {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                <span>{label} ({roleCounts[option]})</span>
              </button>
            );
          })}
        </div>
        {hasFilters && hasMatches ? (
          <PressButton size="sm" onClick={onClearFilters}>Clear filters</PressButton>
        ) : null}
      </div>
    </div>
  );
}
