"use client";

import { FileText } from "lucide-react";

import type { AnyProposalSummary, AnyProposalView } from "@/domains/agents";
import type { EvidenceGroup, TurnResult } from "@/domains/agents/conversation";
import type { AssistantScope } from "./assistant-api";
import { AssistantProposalInline } from "./assistant-proposal-inline";
import styles from "./pilot-assistant.module.css";

export type ReadStateBadge = "complete" | "lower_bound" | "unavailable";

export type AssistantThreadEntry = {
  id: string;
  turn: number;
  personText: string;
  replyText: string;
  readStateBadge?: ReadStateBadge;
  evidence?: EvidenceGroup[];
  proposal?: AnyProposalView | AnyProposalSummary;
  reloadedProposal?: { id: string; status: string | null };
};

const BADGE_LABEL: Record<ReadStateBadge, string> = {
  complete: "Complete read",
  lower_bound: "Lower bound",
  unavailable: "Read unavailable",
};

const BADGE_TONE: Record<ReadStateBadge, "ready" | "hold" | "risk"> = {
  complete: "ready",
  lower_bound: "hold",
  unavailable: "risk",
};

export function classifyReadStateBadge(result: TurnResult): ReadStateBadge | undefined {
  if (result.kind === "failed") return "unavailable";
  if (result.kind === "refused") return "unavailable";
  if (result.kind !== "answer") return undefined;

  const unavailableRead =
    result.readState === "failed" ||
    result.readState === "refused" ||
    result.readState === "no_read" ||
    (!result.grounded && result.evidence.length === 0);
  if (unavailableRead) return "unavailable";

  const hasPartialRead =
    result.evidenceTrimmed ||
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
  const MAX = 3;
  return { labels: labels.slice(0, MAX), overflow: Math.max(0, labels.length - MAX) };
}

type Props = {
  entry: AssistantThreadEntry;
  scope: AssistantScope;
  onProposalUpdated: (entryId: string, proposal: AnyProposalView) => void;
};

export function AssistantThreadItem({ entry, scope, onProposalUpdated }: Props) {
  const evidence = entry.evidence && entry.evidence.length > 0 ? summarizeEvidence(entry.evidence) : null;

  return (
    <li className={styles.turnGroup} data-turn={entry.turn}>
      <div className={styles.personBubble} data-bubble="user" aria-label="You asked">
        <span className={styles.turnRole}>You</span>
        <p className={styles.bubbleText}>{entry.personText}</p>
      </div>

      <div className={styles.assistantBubble} data-bubble="assistant" aria-label="Ask Terroir replied">
        <div className={styles.assistantMetaRow}>
          <span className={styles.assistantRoleWrap}>
            <span className={styles.orbMini} aria-hidden="true" />
            <span className={styles.turnRole}>Terroir Assistant</span>
          </span>
          {entry.readStateBadge ? (
            <span
              className={styles.statusChip}
              data-read-state={entry.readStateBadge}
              data-tone={BADGE_TONE[entry.readStateBadge]}
            >
              {BADGE_LABEL[entry.readStateBadge]}
            </span>
          ) : null}
        </div>

        <p className={styles.bubbleText}>{entry.replyText}</p>

        {evidence && evidence.labels.length > 0 ? (
          <div className={styles.evidenceList} aria-label="Evidence sources">
            {evidence.labels.map((label) => (
              <span key={label} className={styles.evidenceChip}>
                <FileText className={styles.evidenceIcon} strokeWidth={1.9} aria-hidden="true" />
                <span>{label}</span>
              </span>
            ))}
            {evidence.overflow > 0 ? (
              <span className={styles.evidenceChip}>+{evidence.overflow} more</span>
            ) : null}
          </div>
        ) : null}

        {entry.proposal ? (
          <AssistantProposalInline
            proposal={entry.proposal}
            scope={scope}
            onUpdated={(updated) => onProposalUpdated(entry.id, updated)}
          />
        ) : entry.reloadedProposal ? (
          <p className={styles.reloadedProposalNote} role="status">
            Proposal {entry.reloadedProposal.status ?? "recorded"} · Review on Today to inspect full details.
          </p>
        ) : null}
      </div>
    </li>
  );
}
