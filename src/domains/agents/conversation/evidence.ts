import { TOOL_EVIDENCE_CEILING } from "../tools/contract";
import type { EvidenceGroup, EvidenceRef } from "./ports";

export { TOOL_EVIDENCE_CEILING };

/**
 * The evidence a turn keeps for its answer, grouped by the tool call that
 * returned it, so the caller can see which call supports what.
 *
 * - A tool may return up to `TOOL_EVIDENCE_CEILING` references, the canonical
 *   tool contract's per-result ceiling (200, the same number the registry
 *   enforces); more is a tool fault. A long list is otherwise normal (one
 *   reference per row plus the subject).
 * - An observation is (kind, id, asOf). Within one call a repeated observation
 *   counts once; two observations of the same thing at different times are
 *   both kept, so a newer one is never hidden behind an older one. Calls are
 *   never merged: each keeps its own support.
 * - The turn keeps at most `TURN_EVIDENCE_LIMIT` references in all, shared
 *   evenly (max-min fair) across the calls that cited anything. Each call keeps
 *   its leading references, in order. With the tool-call ceiling of 16, every
 *   call keeps at least 12.
 * - Each group says how many observations the call made and how many were
 *   dropped; `evidenceTrimmed` is true whenever any call lost one.
 * - The collector holds only each call's leading `TURN_EVIDENCE_LIMIT`
 *   distinct references plus its count (no call can keep more than the whole
 *   turn budget), so its state stays bounded whatever the tools return.
 */
export const TURN_EVIDENCE_LIMIT = 200;

/** Splits `budget` across `sizes` as evenly as possible, never giving a call more than it has. */
export function shareBudget(sizes: readonly number[], budget: number): number[] {
  const quota = sizes.map(() => 0);
  let left = budget;
  let open = sizes.map((_, index) => index).filter((index) => sizes[index] > 0);
  while (left > 0 && open.length > 0) {
    const share = Math.max(1, Math.floor(left / open.length));
    for (const index of open) {
      const take = Math.min(share, sizes[index] - quota[index], left);
      quota[index] += take;
      left -= take;
    }
    open = open.filter((index) => quota[index] < sizes[index]);
  }
  return quota;
}

export function evidenceCollector() {
  const calls: { callId: string; tool: string; refs: EvidenceRef[]; observed: number }[] = [];
  return {
    add(callId: string, tool: string, refs: readonly EvidenceRef[]): void {
      const seen = new Set<string>();
      const kept: EvidenceRef[] = [];
      for (const ref of refs) {
        const key = JSON.stringify([ref.kind, ref.id, ref.asOf]);
        if (seen.has(key)) continue;
        seen.add(key);
        if (kept.length < TURN_EVIDENCE_LIMIT) kept.push({ kind: ref.kind, id: ref.id, label: ref.label, asOf: ref.asOf });
      }
      if (seen.size > 0) calls.push({ callId, tool, refs: kept, observed: seen.size });
    },
    /** How many references the collector holds right now (at most `TURN_EVIDENCE_LIMIT` per call). */
    retained(): number {
      return calls.reduce((sum, call) => sum + call.refs.length, 0);
    },
    result(): { evidence: EvidenceGroup[]; evidenceTrimmed: boolean } {
      const quota = shareBudget(calls.map((call) => call.observed), TURN_EVIDENCE_LIMIT);
      const evidence = calls.map((call, index) => ({
        callId: call.callId,
        tool: call.tool,
        refs: call.refs.slice(0, quota[index]).map((ref) => ({ ...ref })),
        observed: call.observed,
        dropped: call.observed - quota[index],
        trimmed: quota[index] < call.observed,
      }));
      return { evidence, evidenceTrimmed: evidence.some((group) => group.trimmed) };
    },
  };
}
