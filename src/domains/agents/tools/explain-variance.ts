import { z } from "zod";

import { scopeOf } from "./context";
import {
  isoTime,
  rowCap,
  TOOL_CAPABILITIES,
  TOOL_EVIDENCE_CEILING,
  ToolRefusal,
  toolUuid,
  TRUNCATED_NOTE,
  type AgentTool,
  type EvidenceRef,
} from "./contract";
import { evidenceRef } from "./labels";
import { assertScoped, type ToolPorts, type VarianceCitation, type VariancePackageRow } from "./ports";

export const EXPLAIN_VARIANCE_TOOL = "explain_variance" as const;
export const MAX_WINE_WORDS = 200;
const POS_CAPABILITY = "can_reconcile_pos";
const MAX_CANDIDATES_PER_PACKAGE = 10;
const MAX_CITATIONS_PER_PACKAGE = 12;
const MAX_TOP_CITATIONS = 20;

const inputSchema = z.strictObject({
  packageId: toolUuid.optional().describe("Limit closing-shift reconciliation to one package."),
  wine: z.string().max(MAX_WINE_WORDS).optional().describe("Words of the wines asked about. The wines they fit best come first, so a cut never hides them. Nothing is left out for it."),
  openingAt: isoTime.optional().describe("Opening boundary ISO timestamp (exclusive)."),
  cutoff: isoTime.optional().describe("Closing count cutoff ISO timestamp (inclusive)."),
});
export type ExplainVarianceInput = z.infer<typeof inputSchema>;

const citationSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.string().min(1),
  label: z.string(),
  occurredAt: z.string().nullable(),
  detail: z.string(),
});

const candidateSchema = z.strictObject({
  kind: z.string().min(1),
  label: z.string(),
  attributedMl: z.number().int(),
  evidenceIds: z.array(z.string().min(1)),
});

const availablePackageSchema = z.strictObject({
  status: z.literal("available"),
  packageId: toolUuid,
  wineId: toolUuid,
  label: z.string(),
  vintageYear: z.number().int().nullable(),
  packageVolumeMl: z.number().int().min(1),
  openingMl: z.number().int().min(0),
  expectedMl: z.number().int(),
  countedMl: z.number().int().min(0),
  varianceMl: z.number().int(),
  attributedMl: z.number().int(),
  unexplainedMl: z.number().int(),
  linkedCount: z.number().int().min(0),
  /** Possible explanations. A record that accounts for none of the gap has attributedMl 0. */
  candidates: z.array(candidateSchema),
  /** Present only when more records account for part of the gap than are listed. */
  otherCandidates: z.strictObject({ count: z.number().int().min(1), attributedMl: z.number().int() }).optional(),
  citations: z.array(citationSchema),
});

const unavailablePackageSchema = z.strictObject({
  status: z.literal("unavailable"),
  packageId: toolUuid,
  wineId: toolUuid,
  label: z.string(),
  vintageYear: z.number().int().nullable(),
  packageVolumeMl: z.number().int().min(1),
  expectedMl: z.null(),
  /** Null when no count has covered this wine. */
  countedMl: z.number().int().min(0).nullable(),
  varianceMl: z.null(),
  attributedMl: z.null(),
  unexplainedMl: z.null(),
  reason: z.string(),
  message: z.string(),
  citations: z.array(citationSchema),
});

const outputSchema = z.strictObject({
  status: z.enum(["available", "partial", "unavailable"]),
  posIncluded: z.boolean(),
  openingAt: isoTime,
  cutoff: isoTime,
  unavailableReason: z.string().optional(),
  packages: z.array(z.discriminatedUnion("status", [availablePackageSchema, unavailablePackageSchema])),
  unmappedCount: z.number().int().min(0).nullable(),
  unmappedPosStatus: z.enum(["complete", "unavailable"]).optional(),
  topCitations: z.array(citationSchema),
});
export type ExplainVarianceOutput = z.infer<typeof outputSchema>;

function isPosCitation(citation: VarianceCitation): boolean {
  return citation.kind === "observation" || citation.kind === "link" || citation.kind === "unmapped";
}

function sanitizeCitations(citations: readonly VarianceCitation[], posIncluded: boolean): VarianceCitation[] {
  return posIncluded ? [...citations] : citations.filter((item) => !isPosCitation(item));
}

const squeeze = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, "");

/** How many of the words asked about a label holds, however it is spaced. */
function wordsHeld(wine: string | undefined): (label: string) => number {
  const words = squeeze(wine ?? "").split(/\s+/).filter(Boolean);
  return (label) => { const held = squeeze(label).replace(/\s+/g, ""); return words.filter((word) => held.includes(word)).length; };
}

function mapPackageRow(row: VariancePackageRow, posIncluded: boolean) {
  const cleanCitations = sanitizeCitations(row.citations, posIncluded);
  const shownCitations = cleanCitations.slice(0, MAX_CITATIONS_PER_PACKAGE);
  const citationClipped = shownCitations.length < cleanCitations.length;

  if (row.status === "unavailable") {
    return {
      clipped: citationClipped,
      item: {
        status: "unavailable" as const,
        packageId: row.packageId,
        wineId: row.wineId,
        label: row.label,
        vintageYear: row.vintageYear,
        packageVolumeMl: row.packageVolumeMl,
        expectedMl: null,
        countedMl: row.countedMl,
        varianceMl: null,
        attributedMl: null,
        unexplainedMl: null,
        reason: row.reason,
        message: row.message,
        citations: shownCitations,
      },
    };
  }

  // What accounts for part of the gap comes first, so a cut never hides it behind a record that doesn't.
  const contributes = (item: { attributedMl: number }) => item.attributedMl !== 0;
  const ordered = [...row.candidates.filter(contributes), ...row.candidates.filter((item) => !contributes(item))];
  const shownCandidates = ordered.slice(0, MAX_CANDIDATES_PER_PACKAGE);
  const left = ordered.slice(MAX_CANDIDATES_PER_PACKAGE).filter(contributes);
  const candidateClipped = shownCandidates.length < row.candidates.length;
  return {
    clipped: citationClipped || candidateClipped,
    item: {
      status: "available" as const,
      packageId: row.packageId,
      wineId: row.wineId,
      label: row.label,
      vintageYear: row.vintageYear,
      packageVolumeMl: row.packageVolumeMl,
      openingMl: row.openingMl,
      expectedMl: row.expectedMl,
      countedMl: row.countedMl,
      varianceMl: row.varianceMl,
      attributedMl: row.attributedMl,
      unexplainedMl: row.unexplainedMl,
      linkedCount: row.linkedCount,
      candidates: shownCandidates,
      ...(left.length > 0 ? { otherCandidates: { count: left.length, attributedMl: left.reduce((sum, item) => sum + item.attributedMl, 0) } } : {}),
      citations: shownCitations,
    },
  };
}

export function explainVarianceTool(ports: ToolPorts): AgentTool<ExplainVarianceInput, ExplainVarianceOutput> {
  return {
    name: EXPLAIN_VARIANCE_TOOL,
    description: "Explains closing-shift stock variance for this venue by comparing opening count, movements, POS sales/voids/links, "
      + "physical pours/waste, and closing count. Returns status, openingAt, cutoff, and per-package expectedMl, countedMl, "
      + "varianceMl, attributedMl, unexplainedMl, and evidence citations. Without POS reconciliation permission, POS details "
      + "are omitted and commercial variance is marked unavailable. Never mutates stock. " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context, input) {
      if (!ports.variance) {
        throw new ToolRefusal("unavailable", "Closing-shift reconciliation is not configured.");
      }
      if (input.openingAt && input.cutoff && Date.parse(input.openingAt) >= Date.parse(input.cutoff)) {
        throw new ToolRefusal("invalid_input", "openingAt must be strictly before cutoff.");
      }

      const scope = scopeOf(context);
      const hasPosGrant = context.actor.capabilities.includes(POS_CAPABILITY);
      const snapshot = await ports.variance.readVariance(scope, {
        packageId: input.packageId?.toLowerCase(),
        openingAt: input.openingAt,
        cutoff: input.cutoff,
        includePos: hasPosGrant,
      });
      assertScoped(scope, [snapshot, ...snapshot.packages]);

      const posIncluded = hasPosGrant && snapshot.posIncluded;
      const cap = rowCap(context);
      const held = wordsHeld(input.wine);
      const sorted = [...snapshot.packages].sort((a, b) => held(b.label) - held(a.label) || a.label.localeCompare(b.label) || a.packageId.localeCompare(b.packageId));
      const bounded = sorted.slice(0, cap);
      const mapped = bounded.map((row) => mapPackageRow(row, posIncluded));
      const packages = mapped.map((entry) => entry.item);

      const seenCitations = new Map<string, VarianceCitation>();
      for (const pkg of packages) {
        for (const citation of pkg.citations) {
          if (!seenCitations.has(citation.id)) seenCitations.set(citation.id, citation);
        }
      }
      const allTopCitations = [...seenCitations.values()];
      const topCitations = allTopCitations.slice(0, MAX_TOP_CITATIONS);

      const evidence: EvidenceRef[] = [
        evidenceRef(
          "reconciliation_window",
          `${scope.venueId}:${snapshot.openingAt}:${snapshot.cutoff}`,
          `Closing-shift reconciliation (${snapshot.status}, POS ${posIncluded ? "included" : "omitted"})`,
          snapshot.observedAt,
        ),
      ];
      let evidenceClipped = false;
      for (const citation of allTopCitations) {
        if (evidence.length >= TOOL_EVIDENCE_CEILING) {
          evidenceClipped = true;
          break;
        }
        const safeKind = /^[a-z][a-z0-9_]{0,63}$/.test(citation.kind) ? citation.kind : "reconciliation_evidence";
        const asOf = citation.occurredAt && !Number.isNaN(Date.parse(citation.occurredAt))
          ? citation.occurredAt
          : snapshot.observedAt;
        evidence.push(evidenceRef(safeKind, citation.id, `${citation.label} · ${citation.detail}`, asOf));
      }

      const truncated = bounded.length < sorted.length
        || mapped.some((entry) => entry.clipped)
        || topCitations.length < allTopCitations.length
        || evidenceClipped;

      return {
        data: {
          status: snapshot.status,
          posIncluded,
          openingAt: snapshot.openingAt,
          cutoff: snapshot.cutoff,
          ...(snapshot.unavailableReason ? { unavailableReason: snapshot.unavailableReason } : {}),
          packages,
          unmappedCount: posIncluded ? (snapshot.unmappedPosStatus === "unavailable" ? null : snapshot.unmappedCount) : 0,
          ...(posIncluded && snapshot.unmappedPosStatus ? { unmappedPosStatus: snapshot.unmappedPosStatus } : {}),
          topCitations,
        },
        evidence,
        truncated,
        read: packages.length === 0 ? "empty" : "rows",
      };
    },
  };
}
