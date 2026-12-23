import {
  ReconciliationError, reconciliationResultSchema,
  type Balance, type ReconciliationInput, type ReconciliationResult, type Unavailable,
} from "./contract";
import { applyConsumption, applyMovements } from "./balances";
import { inWindow, prepareEvidence, type Evidence } from "./evidence";
import { countGroup, explain, suggest } from "./explain";
import { inputSha256 } from "./hash";
import type { Cited } from "./returns";

type Package = ReconciliationInput["packages"][number];

function start({ opening, count, ...identity }: Package): Balance {
  // int4 package counts × at most 30,000 ml plus int4 open ml fit exactly.
  const openingMl = opening.sealedPackageCount * identity.packageVolumeMl + opening.openMl;
  const countedMl = count.sealedPackageCount * identity.packageVolumeMl + count.openMl;
  return {
    status: "available", ...identity, count, openingMl, countedMl,
    commercialMl: openingMl, physicalMl: openingMl, expectedMl: 0, varianceMl: 0,
    effects: [], links: [], candidates: [], unexplainedMl: 0,
  };
}

function unavailable({ opening: _opening, count, ...identity }: Package, evidenceIds: string[]): Unavailable {
  return { status: "unavailable", ...identity, count, reason: "ambiguous_revision", evidenceIds };
}

function exact(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new ReconciliationError("unsafe_total");
  return result;
}

function blockedPackages(evidence: Evidence) {
  const blocked = new Map<string, Set<string>>();
  for (const group of evidence.ambiguous) {
    for (const packageId of group.packageIds) {
      const ids = blocked.get(packageId) ?? new Set<string>();
      for (const id of group.evidenceIds) ids.add(id);
      blocked.set(packageId, ids);
    }
  }
  return blocked;
}

function totals(row: Balance) {
  let commercial = BigInt(row.openingMl);
  let physical = commercial;
  for (const item of row.effects) {
    commercial += BigInt(item.commercialDeltaMl);
    physical += BigInt(item.physicalDeltaMl);
  }
  row.commercialMl = exact(commercial);
  row.physicalMl = exact(physical);
  row.expectedMl = row.commercialMl;
  row.varianceMl = exact(BigInt(row.countedMl) - commercial);
}

/**
 * The adapter supplies one scoped window: packages with the opening the
 * previous count established, every row inside the window, the originals those
 * rows reference, and rows after cutoff that may evidence a timing difference.
 */
export function reconcile(raw: unknown): ReconciliationResult {
  const evidence = prepareEvidence(raw);
  const { input, window } = evidence;
  const blocked = blockedPackages(evidence);
  const rows = new Map(input.packages
    .filter(item => !blocked.has(item.packageId))
    .map(item => [item.packageId, start(item)]));
  const cited: Cited = new Set();
  applyMovements(evidence, rows, cited);
  const unclear = applyConsumption(evidence, rows, cited);
  const unmapped = input.unmapped.filter(line => inWindow(window, line.occurredAt));
  const ambiguous = new Set(evidence.ambiguous.flatMap(group => group.evidenceIds));
  for (const { id, financialStatus, hint } of unmapped) {
    const row = hint && rows.get(hint.packageId);
    if (financialStatus === "sale" && hint && row && !ambiguous.has(id)) {
      suggest(row, "unmapped_sale", -hint.quantityMl, id, hint.id);
    }
  }
  for (const row of rows.values()) totals(row);
  const leftOut = [
    ...(input.unavailableCounts ?? []).map(item => countGroup(item.wineId, item.sessionId)),
    ...input.packages.filter(item => unclear.has(item.packageId)).map(item => countGroup(item.wineId, item.count.sessionId)),
  ];
  const withheld = explain([...rows.values()], new Set([...leftOut,
    ...input.packages.filter(item => blocked.has(item.packageId)).map(item => countGroup(item.wineId, item.count.sessionId))]));
  const withheldSwaps = [...new Set(leftOut)].filter(group => withheld.has(group)).sort();
  const body = {
    scope: input.scope, openingAt: input.openingAt, cutoff: input.cutoff,
    rows: input.packages.map(item => rows.get(item.packageId)
      ?? unavailable(item, [...blocked.get(item.packageId)!].sort())),
    unmapped,
    exceptions: evidence.ambiguous,
  };
  const parsed = reconciliationResultSchema.safeParse({
    ...body, inputSha256: inputSha256(evidence, body, cited, withheldSwaps),
  });
  if (!parsed.success) throw new ReconciliationError("inconsistent_result");
  return parsed.data;
}
