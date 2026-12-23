import { reconcile } from "@/domains/pilot/reconciliation";
import type {
  Balance,
  ReconciliationInput,
  ReconciliationResult,
  Unavailable,
} from "@/domains/pilot/reconciliation/contract";
import {
  CANDIDATE_LABELS,
  buildEvidenceIndex,
  resolveCitations,
  shortEvidenceId,
  type CountLines,
  type EvidenceCitation,
  type EvidenceKind,
} from "./evidence-index";

export { CANDIDATE_LABELS };
export type { EvidenceCitation, EvidenceKind };

export type ReconciliationCandidateView = {
  kind: Balance["candidates"][number]["kind"];
  label: string;
  attributedMl: number;
  evidenceIds: string[];
  citations: EvidenceCitation[];
};

/** The two counts one package was compared between. Live reads only. */
export type PackageWindow = {
  /** Null when no opening count exists. */
  openingAt: string | null;
  cutoff: string;
  /** `first_delivery`: the wine had no stock at openingAt because all of it arrived later. */
  openingBasis: "count" | "first_delivery" | "none";
  /** Every part of each count, oldest first. */
  openingSessionIds: string[];
  closingSessionIds: string[];
};

export type ScopedPackageAvailable = {
  status: "available";
  packageId: string;
  wineId: string;
  label: string;
  vintageYear: number | null;
  packageVolumeMl: number;
  openingMl: number;
  expected: number;
  physicalMl: number;
  counted: number;
  variance: number;
  attributed: number;
  unexplained: number;
  linkedCount: number;
  effectsCount: number;
  candidates: ReconciliationCandidateView[];
  citations: EvidenceCitation[];
  count: Balance["count"];
  window?: PackageWindow;
  /** Something the reader must know that this comparison leaves out. Live reads only. */
  note?: string;
};

export type ScopedPackageUnavailable = {
  status: "unavailable";
  packageId: string;
  wineId: string;
  label: string;
  vintageYear: number | null;
  packageVolumeMl: number;
  expected: null;
  /** Null when no count has covered this wine. Never shown as zero. */
  counted: number | null;
  variance: null;
  attributed: null;
  unexplained: null;
  reason: Unavailable["reason"] | "incomplete_history";
  message: string;
  evidenceIds: string[];
  citations: EvidenceCitation[];
  count: Unavailable["count"] | null;
  window?: PackageWindow;
  note?: string;
};

export type ScopedPackageReconciliation = ScopedPackageAvailable | ScopedPackageUnavailable;

export type PackageLabelOverride = { label?: string; wineName?: string; vintageKind?: "unknown" | "non_vintage" | "year" };

export type ScopedReconciliationOptions = {
  labels?: Record<string, PackageLabelOverride>;
  isSyntheticDemo?: boolean;
  scenarioLabel?: string;
  scenarioNotice?: string;
  historyIncomplete?: boolean;
  historyReason?: string;
  evidenceHrefPrefix?: string;
  countLines?: CountLines;
};

export type ScopedReconciliationView = {
  status: "available" | "partial" | "unavailable";
  isSyntheticDemo: boolean;
  scenarioLabel?: string;
  scenarioNotice?: string;
  scope: ReconciliationResult["scope"];
  openingAt: string;
  cutoff: string;
  inputSha256: string | null;
  unavailableReason?: string;
  packages: ScopedPackageReconciliation[];
  /** Sale lines with no wine matched to them. Null when they could not be read, which is not zero. */
  unmappedCount: number | null;
  exceptions: ReconciliationResult["exceptions"];
  result: ReconciliationResult | null;
};

export function packageLabel(
  item: { packageId: string; vintageYear: number | null; packageVolumeMl: number },
  override?: PackageLabelOverride,
): string {
  if (override?.label) return override.label;
  const base = override?.wineName ?? `Package ${shortEvidenceId(item.packageId)}`;
  const vintage = item.vintageYear !== null ? String(item.vintageYear)
    : override?.vintageKind === "non_vintage" ? "NV" : "vintage unknown";
  return `${base} · ${vintage} · ${item.packageVolumeMl} ml`;
}

/** Runs `reconcile(input)` live and formats a UI-ready scoped reconciliation view. */
export function runScopedReconciliation(
  input: ReconciliationInput,
  options: ScopedReconciliationOptions = {},
): ScopedReconciliationView {
  const index = buildEvidenceIndex(input, options.evidenceHrefPrefix, options.countLines);
  const meta = {
    isSyntheticDemo: Boolean(options.isSyntheticDemo),
    ...(options.scenarioLabel ? { scenarioLabel: options.scenarioLabel } : {}),
    ...(options.scenarioNotice ? { scenarioNotice: options.scenarioNotice } : {}),
  };

  if (options.historyIncomplete) {
    const message = options.historyReason ?? "Shift history is incomplete, so expected stock and variance are unavailable.";
    const packages: ScopedPackageUnavailable[] = input.packages.map((pkg) => ({
      status: "unavailable",
      packageId: pkg.packageId,
      wineId: pkg.wineId,
      label: packageLabel(pkg, options.labels?.[pkg.packageId]),
      vintageYear: pkg.vintageYear,
      packageVolumeMl: pkg.packageVolumeMl,
      expected: null,
      counted: pkg.count.sealedPackageCount * pkg.packageVolumeMl + pkg.count.openMl,
      variance: null,
      attributed: null,
      unexplained: null,
      reason: "incomplete_history",
      message,
      evidenceIds: [...pkg.count.eventIds],
      citations: resolveCitations(pkg.count.eventIds, index, options.evidenceHrefPrefix),
      count: pkg.count,
    }));
    return {
      status: "unavailable", ...meta, scope: input.scope, openingAt: input.openingAt, cutoff: input.cutoff,
      inputSha256: null, unavailableReason: message, packages, unmappedCount: input.unmapped.length,
      exceptions: [], result: null,
    };
  }

  const result = reconcile(input);
  const packages: ScopedPackageReconciliation[] = result.rows.map((row) => {
    const label = packageLabel(row, options.labels?.[row.packageId]);
    if (row.status === "unavailable") {
      return {
        status: "unavailable",
        packageId: row.packageId,
        wineId: row.wineId,
        label,
        vintageYear: row.vintageYear,
        packageVolumeMl: row.packageVolumeMl,
        expected: null,
        counted: row.count.sealedPackageCount * row.packageVolumeMl + row.count.openMl,
        variance: null,
        attributed: null,
        unexplained: null,
        reason: row.reason,
        message: "Conflicting POS source revisions fall in this window, so expected stock and variance are unavailable.",
        evidenceIds: row.evidenceIds,
        citations: resolveCitations(row.evidenceIds, index, options.evidenceHrefPrefix),
        count: row.count,
      };
    }
    const candidates: ReconciliationCandidateView[] = row.candidates.map((candidate) => ({
      kind: candidate.kind,
      label: CANDIDATE_LABELS[candidate.kind],
      attributedMl: candidate.attributedMl,
      evidenceIds: candidate.evidenceIds,
      citations: resolveCitations(candidate.evidenceIds, index, options.evidenceHrefPrefix),
    }));
    const attributed = candidates.reduce((sum, item) => sum + item.attributedMl, 0);
    const allEvidenceIds = [
      ...row.links.map((item) => item.id),
      ...row.effects.map((item) => item.id),
      ...candidates.flatMap((item) => item.evidenceIds),
      ...row.count.eventIds,
    ];
    return {
      status: "available",
      packageId: row.packageId,
      wineId: row.wineId,
      label,
      vintageYear: row.vintageYear,
      packageVolumeMl: row.packageVolumeMl,
      openingMl: row.openingMl,
      expected: row.expectedMl,
      physicalMl: row.physicalMl,
      counted: row.countedMl,
      variance: row.varianceMl,
      attributed,
      unexplained: row.unexplainedMl,
      linkedCount: row.links.filter((link) => !link.reversed).length,
      effectsCount: row.effects.length,
      candidates,
      citations: resolveCitations(allEvidenceIds, index, options.evidenceHrefPrefix),
      count: row.count,
    };
  });

  const unavailableCount = packages.filter((item) => item.status === "unavailable").length;
  const status = unavailableCount === packages.length ? "unavailable" : unavailableCount > 0 ? "partial" : "available";
  const unavailableReason = status === "unavailable"
    ? "Reconciliation is unavailable because source history in this window is ambiguous or incomplete."
    : undefined;

  return {
    status, ...meta, scope: result.scope, openingAt: result.openingAt, cutoff: result.cutoff,
    inputSha256: result.inputSha256, ...(unavailableReason ? { unavailableReason } : {}),
    packages, unmappedCount: result.unmapped.length, exceptions: result.exceptions, result,
  };
}
