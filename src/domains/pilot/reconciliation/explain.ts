import { type Balance, priority } from "./contract";
import { compare } from "./evidence";

type Candidate = Balance["candidates"][number];

export function suggest(row: Balance, kind: Candidate["kind"], amount: number, ...ids: string[]) {
  row.candidates.push({ kind, evidenceIds: ids, attributedMl: amount });
}

// A candidate is a hypothesis, not a posting. Keep even competing evidence
// visible at zero, never cross zero or consume an opposite-signed gap.
function allocate(row: Balance) {
  row.candidates.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind)
    || compare(a.evidenceIds[0], b.evidenceIds[0])
    || compare(a.evidenceIds.join(), b.evidenceIds.join()) || a.attributedMl - b.attributedMl);
  row.unexplainedMl = row.varianceMl;
  for (const candidate of row.candidates) {
    candidate.evidenceIds.sort();
    const gap = row.unexplainedMl;
    const amount = candidate.attributedMl;
    candidate.attributedMl = gap < 0 ? Math.max(gap, Math.min(0, amount))
      : Math.min(gap, Math.max(0, amount));
    row.unexplainedMl -= candidate.attributedMl;
  }
}

/** The wine and count session a package row belongs to. */
export const countGroup = (wineId: string, sessionId: string) => JSON.stringify([wineId, sessionId]);

/** Returns the groups in which an unavailable or unclear row withheld a swap that would have been offered. */
export function explain(rows: Balance[], unavailable: ReadonlySet<string>): Set<string> {
  // Count confusion requires a unique, reciprocal match of the original
  // variances in the same wine and session. Never reuse a count across pairs.
  // A row with any attributed amount is not a swap: its gap is already partly
  // explained, and a second explanation would overclaim the variance. An
  // unavailable row in the same wine and session could be the real
  // counterpart, and a gap with an unproved refund has another likely cause,
  // so their groups offer no swap.
  const withheld = new Set<string>();
  const buckets = new Map<string, Balance[]>();
  function key(row: Balance, variance: number) {
    return JSON.stringify([row.wineId, row.count.sessionId, variance]);
  }
  for (const row of rows) {
    allocate(row);
    if (!row.varianceMl || row.unexplainedMl !== row.varianceMl) continue;
    const id = key(row, row.varianceMl);
    const bucket = buckets.get(id) ?? [];
    bucket.push(row);
    buckets.set(id, bucket);
  }
  for (const bucket of buckets.values()) {
    const row = bucket[0];
    if (bucket.length !== 1 || row.varianceMl < 0) continue;
    const opposite = buckets.get(key(row, -row.varianceMl));
    if (opposite?.length !== 1) continue;
    const other = opposite[0];
    const group = countGroup(row.wineId, row.count.sessionId);
    if (unavailable.has(group)) {
      withheld.add(group);
      continue;
    }
    const evidence = [...row.count.eventIds, ...other.count.eventIds].sort();
    for (const match of [row, other]) {
      suggest(match, "wrong_package_or_vintage", match.varianceMl, ...evidence);
      match.unexplainedMl = 0;
    }
  }
  return withheld;
}
