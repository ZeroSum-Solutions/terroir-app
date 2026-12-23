import { z } from "zod";

import type { ModelInput, ModelMessage, ModelStep } from "@/domains/agents/model";
import { EXPLAIN_VARIANCE_TOOL, type ExplainVarianceOutput } from "@/domains/agents/tools";
import { fitReply, replyLength } from "../fit-reply";
import { ml } from "../format-stock";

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
        countedMl: z.number().int().nullable(),
        varianceMl: z.null(),
        attributedMl: z.null(),
        unexplainedMl: z.null(),
        reason: z.string(),
        message: z.string(),
        citations: z.array(citationSchema),
      }),
    ])),
    /** Null when sales that match no wine couldn't be counted, which is so whenever no till is connected. */
    unmappedCount: z.number().int().nullable(),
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
    if (!parsed || typeof parsed !== "object") {
      if (matched) latest = { status: "error", error: "unreadable" };
      continue;
    }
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
    } else {
      // An answer this reader can't follow is still an answer: asking again would only return it again.
      latest = { status: "error", error: "unreadable" };
    }
  }
  return latest;
}

type VariancePackage = ExplainVarianceOutput["packages"][number];

/** What may explain part of a difference, in the words of the count screen's readers. */
const CAUSE: Readonly<Record<string, string>> = {
  sale_in_earlier_window: "a sale from before the first count",
  comp_in_earlier_window: "a comped glass from before the first count",
  pour_in_earlier_window: "a pour from before the first count",
  pour_after_cutoff: "a pour after the last count",
  receipt_reversed_after_cutoff: "a delivery taken back after the last count",
  reversal_of_earlier_window: "an entry undone from before the first count",
  transfer_booked_in_earlier_window: "a transfer recorded before the first count",
  unmatched_pour: "a pour with no matching sale",
  void_or_refund: "a voided or refunded sale",
  duplicate_import: "a sale recorded twice",
  late_receipt: "a delivery recorded late",
  transfer_not_received: "a transfer that hasn’t arrived",
  unmapped_sale: "a sale that isn’t matched to a wine",
  wrong_package_or_vintage: "a different size or vintage",
};

/** "Dec 22, 3:24 AM" at the venue. A time that can't be read is left out rather than shown raw. */
function venueTime(iso: string, timeZone: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const show = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const;
  try { return new Intl.DateTimeFormat("en-US", { ...show, timeZone }).format(at); } catch { return null; }
}

const gap = (value: number) => (value < 0 ? `${ml(-value)} short` : `${ml(value)} over`);
const wines = (count: number) => `${count} ${count === 1 ? "wine" : "wines"}`;

const MAX_REASONS = 4;
/** The reader's own reason, without the part every reason ends in. */
const plainReason = (message: string) => message
  .replace(/,? so expected stock and variance are unavailable(?: for it)?\./gi, ".")
  .replace(/ ?Expected stock and variance are unavailable\./gi, "").trim();

/** What the report says about itself, beyond the reasons its wines already give. */
function reportNotes(reason: string | undefined, rows: readonly { message: string }[]): string[] {
  let left = plainReason(reason ?? "").replace(/^Reconciliation is unavailable because [^.]*\./, "");
  for (const row of rows) left = left.replace(plainReason(row.message), "");
  return left.trim() ? [left.trim()] : [];
}

/** Each different reason once, with how many wines it holds for. */
function describeUncompared(rows: readonly Extract<VariancePackage, { status: "unavailable" }>[]): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(plainReason(row.message), (counts.get(plainReason(row.message)) ?? 0) + 1);
  const reasons = [...counts].sort((a, b) => b[1] - a[1]);
  const left = reasons.slice(MAX_REASONS).reduce((sum, [, count]) => sum + count, 0);
  return [
    ...reasons.slice(0, MAX_REASONS).map(([reason, count]) => `${wines(count)} couldn’t be compared: ${reason}`),
    ...(left > 0 ? [`${wines(left)} couldn’t be compared for other reasons.`] : []),
  ];
}

function describeDifference(pkg: Extract<VariancePackage, { status: "available" }>): string {
  return [
    `- ${pkg.label}: ${gap(pkg.varianceMl)}. Expected ${ml(pkg.expectedMl)}, counted ${ml(pkg.countedMl)}.`,
    ...pkg.candidates.slice(0, 5).map((item) => `  May be ${CAUSE[item.kind] ?? "another entry"}: ${ml(Math.abs(item.attributedMl))}.`),
    ...(pkg.unexplainedMl !== 0 && pkg.candidates.length > 0 ? [`  Not explained yet: ${ml(Math.abs(pkg.unexplainedMl))}.`] : []),
    ...(pkg.candidates.length === 0 ? ["  Nothing on record explains it."] : []),
  ].join("\n");
}

function formatVarianceAnswer(result: Exclude<VarianceTurnResult, { status: "none" }>, timeZone: string): string {
  if (result.status === "refused" && result.code === "forbidden") return "Your account can’t compare counts here. Ask the restaurant’s owner if you need it.";
  if (result.status !== "ok") return "The counts couldn’t be compared just now. Ask again in a moment.";

  const { output, truncated } = result;
  const compared = output.packages.filter((pkg) => pkg.status === "available");
  const unknown = output.packages.filter((pkg) => pkg.status === "unavailable");
  const conflicted = unknown.filter((pkg) => pkg.reason === "ambiguous_revision").length;
  const uncovered = describeUncompared(unknown.filter((pkg) => pkg.reason !== "ambiguous_revision"));
  const report = reportNotes(output.unavailableReason, unknown);
  const sales = output.unmappedCount === null ? ["Sales that aren’t matched to a wine couldn’t be checked."]
    : output.unmappedCount ? [`${output.unmappedCount} ${output.unmappedCount === 1 ? "sale isn’t" : "sales aren’t"} matched to a wine yet.`] : [];
  const clipped = truncated ? ["This isn’t everything: some records didn’t fit."] : [];
  if (compared.length === 0) {
    if (!output.posIncluded) return "Your account can’t see sales here, and a difference can’t be worked out without them. Ask the restaurant’s owner if you need it.";
    const why = conflicted > 0 ? `${truncated ? "None of the wines this could read can be compared" : "The counts can’t be compared"}, because some sales records for this time don’t agree with each other.`
      : `${truncated ? "None of the wines this could read can be compared yet." : "There’s nothing to compare yet."} ${uncovered.length + report.length > 0 ? [...uncovered, ...report].join(" ")
        : "It takes two counts that cover the same bottles in the same places, such as one before service and one after."}`;
    return fitReply(why, [...(conflicted > 0 ? [...uncovered, ...report] : []), ...sales, ...clipped], MAX_VARIANCE_REPLY_CHARS);
  }

  const from = venueTime(output.openingAt, timeZone), to = venueTime(output.cutoff, timeZone);
  const different = compared.filter((pkg) => pkg.varianceMl !== 0)
    .sort((a, b) => a.varianceMl - b.varianceMl);
  const header = different.length === 0
    ? `${truncated ? "Every wine this could read and compare" : "Everything that could be compared"} matches: ${wines(compared.length)}${from && to ? `, from ${from} to ${to}` : ""}.`
    : `${wines(different.length)} of ${compared.length} ${different.length === 1 ? "differs" : "differ"}${from && to ? ` between the counts on ${from} and ${to}` : ""}.`;
  const footer = [
    ...report, ...uncovered,
    ...(conflicted > 0 ? [`${wines(conflicted)} couldn’t be compared, because the sales records for ${conflicted === 1 ? "it" : "them"} don’t agree with each other.`] : []),
    ...sales, ...clipped,
  ];

  const render = (count: number) => {
    const left = different.length - count;
    return { body: [header, ...different.slice(0, count).map(describeDifference)].join("\n"),
      notes: [...(left > 0 ? [`${left} more ${left === 1 ? "difference isn’t" : "differences aren’t"} shown.`] : []), ...footer] };
  };
  let count = Math.min(different.length, MAX_DISPLAYED_PACKAGES);
  const length = ({ body, notes }: ReturnType<typeof render>) => replyLength(body, notes);
  while (count > 1 && length(render(count)) > MAX_VARIANCE_REPLY_CHARS) count -= 1;
  const { body, notes } = render(count);
  return fitReply(body, notes, MAX_VARIANCE_REPLY_CHARS);
}

/** Two-step deterministic variance handler for the guided demo model. */
export function handleVarianceStep(input: ModelInput): ModelStep {
  const variance = readCurrentTurnVariance(input.messages);
  if (variance.status === "none") {
    const hasTool = input.tools.some((tool) => tool.name === EXPLAIN_VARIANCE_TOOL);
    if (!hasTool) {
      return { kind: "say", text: "Your account can’t compare counts here. Ask the restaurant’s owner if you need it." };
    }
    const entity = input.context.screen.entity;
    const toolInput = entity?.kind === "package" ? { packageId: entity.id } : {};
    return { kind: "tool", callId: VARIANCE_CALL_ID, name: EXPLAIN_VARIANCE_TOOL, input: toolInput };
  }
  return { kind: "say", text: formatVarianceAnswer(variance, input.context.place.timezone) };
}

export const handleVarianceIntent = handleVarianceStep;
