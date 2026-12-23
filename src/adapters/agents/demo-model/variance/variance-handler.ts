import { z } from "zod";

import type { ModelInput, ModelMessage, ModelStep } from "@/domains/agents/model";
import { EXPLAIN_VARIANCE_TOOL, type ExplainVarianceOutput } from "@/domains/agents/tools";
import {
  causeWords, gapWords as gap, NO_SALES_ACCESS, plainReason, reportNotes, SALES_UNCHECKED, TWO_COUNTS_NEEDED, venueTime, wineCount as wines,
} from "@/domains/pilot/reconciliation/plain-words";
import { fitReply, replyLength } from "../fit-reply";
import { fitsWords } from "../follow-up/words";
import { ml } from "../format-stock";
import { isAuthorizationRefusal } from "../lookups/run-lookup";
import { namedVenueTime } from "../venue-time";
import { namedWine } from "./named-wine";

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
        otherCandidates: z.object({ count: z.number().int().min(1), attributedMl: z.number().int() }).optional(),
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

const MAX_REASONS = 4;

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
  // A record that accounts for none of the gap is no explanation of it.
  const causes = pkg.candidates.filter((item) => item.attributedMl !== 0);
  const other = pkg.otherCandidates;
  return [
    `- ${pkg.label}: ${gap(pkg.varianceMl)}. Expected ${ml(pkg.expectedMl)}, counted ${ml(pkg.countedMl)}.`,
    ...causes.map((item) => `  May be ${causeWords(item.kind)}: ${ml(Math.abs(item.attributedMl))}.`),
    ...(other ? [`  ${other.count} more ${other.count === 1 ? "record" : "records"} may explain another ${ml(Math.abs(other.attributedMl))}.`] : []),
    ...(pkg.unexplainedMl !== 0 && causes.length > 0 ? [`  Not explained yet: ${ml(Math.abs(pkg.unexplainedMl))}.`] : []),
    ...(causes.length === 0 ? ["  Nothing on record explains it."] : []),
  ].join("\n");
}

/** A wine compared between other counts than the report's own says so in its label. */
const HAS_OWN_COUNTS = /\((?:counted|no stock at) \d{4}-\d{2}-\d{2} /;

function formatVarianceAnswer(result: Exclude<VarianceTurnResult, { status: "none" }>, timeZone: string, named: string): string {
  if (result.status === "refused" && result.code === "forbidden") return "Your account can’t compare counts here. Ask the restaurant’s owner if you need it.";
  if (result.status === "refused" && isAuthorizationRefusal(result.code)) return "Comparing counts could not be completed for you here. Ask the restaurant’s owner if you need it.";
  if (result.status !== "ok") return "The counts couldn’t be compared just now. Ask again in a moment.";

  const { truncated } = result;
  const found = named === "" ? [] : result.output.packages.filter((pkg) => fitsWords(pkg.label, named));
  if (named !== "" && found.length === 0 && result.output.packages.length > 0) {
    // The words may name no wine at all, so the report still follows what was not found.
    const missed = `${truncated ? "Nothing this could read" : "No wine in this comparison"} matches “${named}”. Here is everything ${truncated ? "it could read" : "that was compared"}.`;
    return `${missed}\n\n${formatVarianceAnswer(result, timeZone, "")}`;
  }
  const output = found.length > 0 ? { ...result.output, packages: found } : result.output;
  const matching = found.length > 0 ? ` matching “${named}”` : "";
  const compared = output.packages.filter((pkg) => pkg.status === "available");
  const unknown = output.packages.filter((pkg) => pkg.status === "unavailable");
  const conflicted = unknown.filter((pkg) => pkg.reason === "ambiguous_revision").length;
  const uncovered = describeUncompared(unknown.filter((pkg) => pkg.reason !== "ambiguous_revision"));
  const report = reportNotes(output.unavailableReason, unknown);
  const sales = output.unmappedCount === null ? [SALES_UNCHECKED]
    : output.unmappedCount ? [`${output.unmappedCount} ${output.unmappedCount === 1 ? "sale isn’t" : "sales aren’t"} matched to a wine yet.`] : [];
  const clipped = truncated ? ["This isn’t everything: some records didn’t fit."] : [];
  if (compared.length === 0) {
    if (!output.posIncluded) return NO_SALES_ACCESS;
    const why = conflicted > 0 ? `${truncated ? "None of the wines this could read can be compared" : "The counts can’t be compared"}, because some sales records for this time don’t agree with each other.`
      : `${truncated ? "None of the wines this could read can be compared yet." : "There’s nothing to compare yet."} ${uncovered.length + report.length > 0 ? [...uncovered, ...report].join(" ")
        : TWO_COUNTS_NEEDED}`;
    return fitReply(why, [...(conflicted > 0 ? [...uncovered, ...report] : []), ...sales, ...clipped], MAX_VARIANCE_REPLY_CHARS);
  }

  const known = venueTime(output.openingAt, timeZone) !== null && venueTime(output.cutoff, timeZone) !== null;
  const from = namedVenueTime(output.openingAt, timeZone), to = namedVenueTime(output.cutoff, timeZone);
  const oneWindow = !compared.some((pkg) => HAS_OWN_COUNTS.test(pkg.label));
  const span = !known ? "" : oneWindow ? ` between the counts on ${from} and ${to}` : ` in the report from ${from} to ${to}`;
  const different = compared.filter((pkg) => pkg.varianceMl !== 0)
    .sort((a, b) => a.varianceMl - b.varianceMl);
  const when = known ? `, from ${from} to ${to}` : "";
  const header = different.length === 0
    ? found.length > 0 ? `No difference for “${named}”${truncated ? " in what this could read" : ""}: ${wines(compared.length)} compared${when}.`
      : `${truncated ? "Every wine this could read and compare" : "Everything that could be compared"} matches: ${wines(compared.length)}${when}.`
    : `${wines(different.length)} of ${compared.length}${matching} ${different.length === 1 ? "differs" : "differ"}${span}.${known && !oneWindow ? " A wine counted at other times says so beside its name." : ""}`;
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
    // The page's wine is not the answer to a question that names another one.
    const { words, onPage } = namedWine(input.messages);
    const toolInput = entity?.kind === "package" && (words === "" || onPage) ? { packageId: entity.id } : {};
    return { kind: "tool", callId: VARIANCE_CALL_ID, name: EXPLAIN_VARIANCE_TOOL, input: toolInput };
  }
  return { kind: "say", text: formatVarianceAnswer(variance, input.context.place.timezone, namedWine(input.messages).words) };
}

export const handleVarianceIntent = handleVarianceStep;
