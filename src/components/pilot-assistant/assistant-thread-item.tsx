"use client";

import type { AnyProposalSummary, AnyProposalView } from "@/domains/agents";
import type { EvidenceGroup, ReadLabels, TurnResult } from "@/domains/agents/conversation";
import type { AssistantScope } from "./assistant-api";
import { AssistantProposalInline } from "./assistant-proposal-inline";
import type { Hold } from "./leave-guard";
import { LeaveLink } from "./leave-link";
import styles from "./pilot-assistant.module.css";

export type ReadStateBadge = "complete" | "lower_bound" | "unavailable" | "no_read";

export type AssistantThreadEntry = {
  id: string;
  /** When what it says about its proposal was asked for: a `moment`. */
  asOf: number;
  turn: number;
  personText: string;
  replyText: string;
  readStateBadge?: ReadStateBadge;
  evidence?: EvidenceGroup[];
  proposal?: AnyProposalView | AnyProposalSummary;
  /** Answered just now, not read back from the server. */
  fresh?: boolean;
  /** The server hasn't stored how this turn ended yet. */
  pending?: boolean;
  /** Unfinished for so long that the server takes its first attempt as lost. */
  overdue?: boolean;
  reloadedProposal?: { id: string; status: string | null };
  /** `proposal` says how it was decided, but its details couldn't be loaded. They are tried again at the next look. */
  detailsMissing?: boolean;
};

/** Only a reply a person should be careful with carries a label; a full answer or plain help needs none. */
const BADGE: Partial<Record<ReadStateBadge, { label: string; tone: "hold" | "risk" }>> = {
  lower_bound: { label: "Partial list", tone: "hold" },
  unavailable: { label: "Couldn’t check", tone: "risk" },
};

/** An answer on the wire also says how many lookups failed (`ReadLabels`), though `TurnResult` doesn’t list it. */
export function classifyReadStateBadge(result: TurnResult & Pick<ReadLabels, "lookupFaults">): ReadStateBadge | undefined {
  if (result.kind === "failed") return "unavailable";
  if (result.kind === "refused") return "unavailable";
  if (result.kind !== "answer") return undefined;

  const unavailableRead =
    result.readState === "failed" ||
    result.readState === "refused" ||
    (result.readState === undefined && !result.grounded && result.evidence.length === 0);
  if (unavailableRead) return "unavailable";
  if (result.readState === "no_read") return "no_read";

  const hasPartialRead =
    result.evidenceTrimmed || (result.lookupFaults ?? 0) > 0 || result.refusals.length > 0 ||
    Boolean(result.reads?.some((read) => read.truncated || read.uncounted !== undefined));
  return hasPartialRead ? "lower_bound" : "complete";
}

function summarizeEvidence(groups: readonly EvidenceGroup[]): { labels: string[]; overflow: number } {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const group of groups) {
    for (const ref of group.refs) {
      const text = ref.label.trim() || `${ref.kind} ${ref.id.slice(0, 8)}`;
      if (seen.has(text)) continue;
      seen.add(text);
      labels.push(text);
    }
  }
  const MAX = 12;
  return { labels: labels.slice(0, MAX), overflow: Math.max(0, labels.length - MAX) };
}

const RELOADED_NOTE: Record<string, string> = {
  pending: "This is waiting for a decision. You can confirm or reject it on Today.",
  executed: "This was confirmed. The details are on Today.",
  undone: "This was confirmed and then undone. The details are on Today.",
  rejected: "This was rejected, so stock didn’t change.",
  failed: "This couldn’t be saved, so stock didn’t change.",
  stale: "Something changed before this was confirmed, so it wasn’t saved.",
};

function reloadedNote(status: string | null): string {
  return (status ? RELOADED_NOTE[status] : undefined) ?? "The details are on Today.";
}

type Props = {
  entry: AssistantThreadEntry;
  scope: AssistantScope;
  onProposalUpdated: (entryId: string, proposal: AnyProposalView, readAt?: number) => void;
  /** The link to Today was followed, so a panel over the page can step aside. */
  onLeave?: () => void;
  /** A question is still waiting for its answer. Leaving for Today could drop it, so the link waits too. */
  asking?: boolean;
  /** The last question failed or never finished. Only this chat can send it again, so the link waits for that too. */
  unanswered?: boolean;
  /** What leaving could lose, so the link asks first. */
  hold?: Hold | null;
  onHolding?: (entryId: string, holding: "deciding" | "note" | null) => void;
  shown?: boolean;
};

/** Opens this one on Today by its id, so it is reachable however old it is. */
function TodayLink({ scope, proposalId, hold, shown, onLeave }: { scope: AssistantScope; proposalId: string; hold: Hold | null; shown: boolean; onLeave?: () => void }) {
  const href = `/pilot/today?${new URLSearchParams({ businessId: scope.businessId, venueId: scope.venueId, proposalId })}`;
  return (
    <LeaveLink
      href={href}
      screen="Today"
      className="mt-xs inline-flex min-h-11 items-center text-body-sm font-medium text-ink underline underline-offset-4 focus-ring"
      hold={hold}
      shown={shown}
      onLeave={onLeave}
    >
      Open it on Today
    </LeaveLink>
  );
}

export function AssistantThreadItem({ entry, scope, onProposalUpdated, onLeave, asking = false, unanswered = false, hold = null, onHolding, shown = true }: Props) {
  const badge = entry.readStateBadge ? BADGE[entry.readStateBadge] : undefined;
  const evidence = entry.evidence && entry.evidence.length > 0 ? summarizeEvidence(entry.evidence) : null;

  return (
    <li className={styles.turnGroup} data-turn={entry.turn} data-read-state={entry.readStateBadge}>
      <div className={styles.personBubble} data-bubble="user" aria-label="You asked">
        <span className={styles.turnRole}>You</span>
        <p className={styles.bubbleText}>{entry.personText}</p>
      </div>

      <div className={styles.assistantBubble} data-bubble="assistant" aria-label="Ask Terroir replied">
        <div className={styles.assistantMetaRow}>
          <span className={styles.assistantRoleWrap}>
            <span className={styles.turnRole}>Ask Terroir</span>
          </span>
          {badge ? <span className={styles.statusChip} data-tone={badge.tone}>{badge.label}</span> : null}
        </div>

        <p className={styles.bubbleText}>{entry.replyText}</p>

        {evidence && evidence.labels.length > 0 ? (
          <details className={styles.evidence}>
            <summary className={styles.evidenceSummary}>Records looked at ({evidence.labels.length + evidence.overflow})</summary>
            <ul className={styles.evidenceList}>
              {evidence.labels.map((label) => <li key={label}>{label}</li>)}
              {evidence.overflow > 0 ? <li>and {evidence.overflow} more</li> : null}
            </ul>
          </details>
        ) : null}

        {entry.proposal ? (
          <AssistantProposalInline
            proposal={entry.proposal}
            asOf={entry.asOf}
            scope={scope}
            onUpdated={(updated, readAt) => onProposalUpdated(entry.id, updated, readAt)}
            onHolding={(holding) => onHolding?.(entry.id, holding)}
          />
        ) : entry.reloadedProposal ? (
          <>
            <p className={styles.reloadedProposalNote} role="status">
              {reloadedNote(entry.reloadedProposal.status)}
            </p>
            {asking || unanswered
              ? <p className="mt-xs text-body-sm text-ink-soft">{asking
                ? "You can open it on Today once your question is answered."
                : "Your last question hasn’t been answered, and leaving now could lose it. Finish it first, then open this on Today."}</p>
              : <TodayLink scope={scope} proposalId={entry.reloadedProposal.id} hold={hold} shown={shown} onLeave={onLeave} />}
          </>
        ) : null}
      </div>
    </li>
  );
}
