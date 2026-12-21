import { z } from "zod";

import type { ModelInput, ModelMessage, ModelStep } from "@/domains/agents/model";
import { EXPLAIN_VARIANCE_TOOL, type ExplainVarianceOutput } from "@/domains/agents/tools";

export const VARIANCE_CALL_ID = "guided-variance-1" as const;
export const MAX_VARIANCE_REPLY_CHARS = 6000;
const MAX_DISPLAYED_PACKAGES = 12;

const VARIANCE_PATTERNS = [
  /\bwhy\s+(?:are\s+we|am\s+i|is\s+(?:it|stock|this))\s+short\b/i,
  /\bshort(?:age)?\b/i,
  /\bvariance\b/i,
  /\bmissing\s+bottles?\b/i,
  /\breconcil(?:e|ing|iation)\b/i,
  /\bdiscrepanc(?:y|ies)\b/i,
  /\bclosing\s+shift\b/i,
  /\bunexplained\b/i,
];

const citationSchema = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  occurredAt: z.string().nullable(),
  detail: z.string(),
});

const candidateSchema = z.object({
  kind: z.string(),
  label: z.string(),
  attributedMl: z.number().int(),
  evidenceIds: z.array(z.string()),
});

const varianceEnvelopeSchema = z.object({
  data: z.object({
    status: z.enum(["available", "partial", "unavailable"]),
    posIncluded: z.boolean(),
    openingAt: z.string(),
    cutoff: z.string(),
    unavailableReason: z.string().optional(),
    packages: z.array(z.union([
      z.object({
        status: z.literal("available"),
        packageId: z.string(),
        wineId: z.string(),
        label: z.string(),
        vintageYear: z.number().int().nullable(),
        packageVolumeMl: z.number().int(),
        openingMl: z.number().int(),
        expectedMl: z.number().int(),
        countedMl: z.number().int(),
        varianceMl: z.number().int(),
        attributedMl: z.number().int(),
        unexplainedMl: z.number().int(),
        linkedCount: z.number().int(),
        candidates: z.array(candidateSchema),
        citations: z.array(citationSchema),
      }),
      z.object({
        status: z.literal("unavailable"),
        packageId: z.string(),
        wineId: z.string(),
        label: z.string(),
        vintageYear: z.number().int().nullable(),
        packageVolumeMl: z.number().int(),
        expectedMl: z.null(),
        countedMl: z.number().int(),
        varianceMl: z.null(),
        attributedMl: z.null(),
        unexplainedMl: z.null(),
        reason: z.string(),
        message: z.string(),
        citations: z.array(citationSchema),
      }),
    ])),
    unmappedCount: z.number().int(),
    topCitations: z.array(citationSchema),
  }),
  truncated: z.boolean(),
});

type VarianceTurnResult =
  | { status: "none" }
  | { status: "ok"; output: ExplainVarianceOutput; truncated: boolean }
  | { status: "refused"; code: string; note?: string }
  | { status: "error"; error: string };

/** Pure detector for closing-shift reconciliation and shortage questions. */
export function isVarianceQuestion(text: string): boolean {
  const normalized = text.trim().replace(/\s+/g, " ");
  if (normalized.length === 0) return false;
  return VARIANCE_PATTERNS.some((pattern) => pattern.test(normalized));
}

function safeParseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

function readCurrentTurnVariance(messages: readonly ModelMessage[]): VarianceTurnResult {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") { lastUser = i; break; }
  }
  const slice = messages.slice(lastUser + 1);
  const callIds = new Set<string>();
  for (const msg of slice) {
    if (msg.role !== "assistant" || !msg.callId) continue;
    const parsed = safeParseJson(msg.text);
    if (parsed && typeof parsed === "object" && (parsed as { tool?: unknown }).tool === EXPLAIN_VARIANCE_TOOL) {
      callIds.add(msg.callId);
    }
  }
  let latest: VarianceTurnResult = { status: "none" };
  for (const msg of slice) {
    if (msg.role !== "tool") continue;
    const matched = msg.callId !== undefined && callIds.has(msg.callId);
    const parsed = safeParseJson(msg.text);
    if (!parsed || typeof parsed !== "object") continue;
    const record = parsed as Record<string, unknown>;
    const ok = varianceEnvelopeSchema.safeParse(record);
    if (ok.success && (matched || callIds.size === 0)) {
      latest = { status: "ok", output: ok.data.data, truncated: ok.data.truncated };
      continue;
    }
    if (!matched) continue;
    if (typeof record.refused === "string") {
      latest = { status: "refused", code: record.refused, ...(typeof record.note === "string" ? { note: record.note } : {}) };
    } else if (typeof record.error === "string") {
      latest = { status: "error", error: record.error };
    }
  }
  return latest;
}

function signedMl(value: number): string {
  return `${value > 0 ? "+" : ""}${value} ml`;
}

function clampReply(text: string): string {
  if (text.length <= MAX_VARIANCE_REPLY_CHARS) return text;
  const suffix = "\n...(truncated to fit reply limit)";
  return text.slice(0, MAX_VARIANCE_REPLY_CHARS - suffix.length) + suffix;
}

function formatPackageBlock(pkg: ExplainVarianceOutput["packages"][number]): string {
  if (pkg.status === "unavailable") {
    const ids = pkg.citations.slice(0, 4).map((c) => c.id).join(", ");
    const citeNote = ids ? ` [evidence: ${ids}]` : "";
    return `- ${pkg.label}: unavailable (${pkg.reason}) · counted ${pkg.countedMl} ml — ${pkg.message}${citeNote}`;
  }
  const lines = [
    `- ${pkg.label}: expected ${pkg.expectedMl} ml, counted ${pkg.countedMl} ml, variance ${signedMl(pkg.varianceMl)}, attributed ${signedMl(pkg.attributedMl)}, unexplained ${signedMl(pkg.unexplainedMl)} (linked sale+pour pairs: ${pkg.linkedCount}).`,
  ];
  for (const candidate of pkg.candidates.slice(0, 5)) {
    const ev = candidate.evidenceIds.slice(0, 3).join(", ");
    lines.push(`  • ${candidate.label}: ${signedMl(candidate.attributedMl)} [evidence: ${ev}]`);
  }
  const citeIds = pkg.citations.slice(0, 6).map((c) => c.id).join(", ");
  if (citeIds) lines.push(`  • Evidence IDs: ${citeIds}`);
  return lines.join("\n");
}

function formatVarianceAnswer(result: Exclude<VarianceTurnResult, { status: "none" }>): string {
  if (result.status === "refused") {
    const note = result.note ? `: ${result.note}` : "";
    return clampReply(`Closing-shift reconciliation was refused (${result.code})${note}. Nothing was read.`);
  }
  if (result.status === "error") {
    return clampReply(`Closing-shift reconciliation failed (${result.error}). Nothing was read.`);
  }

  const { output, truncated } = result;
  const header: string[] = [
    `Closing-shift reconciliation (${output.status}, window ${output.openingAt} to ${output.cutoff}):`,
  ];
  if (!output.posIncluded) {
    header.push("POS details omitted: POS reconciliation access is not assigned for this actor.");
  }
  if (output.unavailableReason) header.push(`Reason: ${output.unavailableReason}`);
  if (output.packages.length === 0) {
    header.push("No packages were found in this reconciliation window.");
    return clampReply(header.join("\n"));
  }

  const footer: string[] = [];
  if (output.unmappedCount === null) footer.push("Unmapped POS lines could not be verified in this window.");
  else if (output.unmappedCount > 0) footer.push(`Unmapped POS lines in window: ${output.unmappedCount}.`);
  if (truncated) footer.push("Result truncated: narrow by package to inspect all reconciliation evidence.");

  const shown: string[] = [];
  const cap = Math.min(output.packages.length, MAX_DISPLAYED_PACKAGES);
  for (let i = 0; i < cap; i += 1) {
    const block = formatPackageBlock(output.packages[i]);
    const omittedCount = output.packages.length - (shown.length + 1);
    const omittedLine = omittedCount > 0 ? [`...and ${omittedCount} more package(s) omitted.`] : [];
    const candidate = [...header, ...shown, block, ...omittedLine, ...footer].join("\n");
    if (candidate.length > MAX_VARIANCE_REPLY_CHARS) break;
    shown.push(block);
  }

  const omitted = output.packages.length - shown.length;
  const lines = [...header, ...shown, ...(omitted > 0 ? [`...and ${omitted} more package(s) omitted.`] : []), ...footer];
  return clampReply(lines.join("\n"));
}

/** Two-step deterministic variance handler for the guided demo model. */
export function handleVarianceStep(input: ModelInput): ModelStep {
  const variance = readCurrentTurnVariance(input.messages);
  if (variance.status === "none") {
    const hasTool = input.tools.some((tool) => tool.name === EXPLAIN_VARIANCE_TOOL);
    if (!hasTool) {
      return { kind: "say", text: "Closing-shift reconciliation is not available with your current access. Nothing was read." };
    }
    const entity = input.context.screen.entity;
    const toolInput = entity?.kind === "package" ? { packageId: entity.id } : {};
    return { kind: "tool", callId: VARIANCE_CALL_ID, name: EXPLAIN_VARIANCE_TOOL, input: toolInput };
  }
  return { kind: "say", text: formatVarianceAnswer(variance) };
}

export const handleVarianceIntent = handleVarianceStep;
