import type { EvidenceRef } from "./ports";

/**
 * Evidence a turn keeps for its answer. A read tool may return one reference
 * per row plus one for the subject (201 at a 200-row budget), so a long list is
 * not a fault: a tool may return up to `TOOL_EVIDENCE_CEILING` references, the
 * turn keeps the first `TURN_EVIDENCE_LIMIT` distinct ones, and says when it
 * dropped any.
 */
export const TOOL_EVIDENCE_CEILING = 10_000;
export const TURN_EVIDENCE_LIMIT = 200;

export function evidenceCollector() {
  const kept: EvidenceRef[] = [];
  const seen = new Set<string>();
  let trimmed = false;
  return {
    add(refs: readonly EvidenceRef[]): void {
      for (const ref of refs) {
        const key = JSON.stringify([ref.kind, ref.id]);
        if (seen.has(key)) continue;
        seen.add(key);
        if (kept.length < TURN_EVIDENCE_LIMIT) kept.push({ kind: ref.kind, id: ref.id, label: ref.label, asOf: ref.asOf });
        else trimmed = true;
      }
    },
    result(): { evidence: EvidenceRef[]; evidenceTrimmed: boolean } {
      return { evidence: kept.map((ref) => ({ ...ref })), evidenceTrimmed: trimmed };
    },
  };
}
