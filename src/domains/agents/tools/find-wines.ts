import { z } from "zod";

import { scopeOf } from "./context";
import {
  isoTime, rowCap, STOCK_ADVISORY_NOTE, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, TOOL_ROW_CEILING, ToolRefusal, toolUuid, TRUNCATED_NOTE,
  type AgentTool, type EvidenceRef,
} from "./contract";
import { evidenceRef, wineLabel } from "./labels";
import { assertScoped, type FoundWineRow, type ToolPorts, type WineFactSource, type WineLeftOutRow } from "./ports";

export const FIND_WINES_TOOL = "find_wines" as const;
/** The longest request the tool reads. A longer one is refused, never cut: a cut could drop a "not". */
export const FIND_WINES_MAX_QUERY = 500;
/** Few enough to read out, and to fit what a model is sent. */
const DEFAULT_WINES = 10;
const MAX_LEFT_OUT_NAMES = 3;

const FACT_FIELDS = ["style", "sweetness", "body", "grapes"] as const;
const SOURCE_KINDS = ["owner_label", "owner_tasting", "producer_document"] as const;
const LEFT_OUT_REASONS = [
  "facts_not_recorded", "vintage_unknown", "grapes_unclear", "refused_on_label", "sources_disagree", "recorded_otherwise", "does_not_suit", "not_the_name",
] as const;

const inputSchema = z.strictObject({
  query: z.string().trim().min(1).max(FIND_WINES_MAX_QUERY),
  limit: z.number().int().min(1).max(TOOL_ROW_CEILING).optional(),
});

const sourcesSchema = z.array(z.strictObject({ assertionId: toolUuid, sourceKind: z.enum(SOURCE_KINDS), observedAt: isoTime }));
const statementSchema = z.strictObject({ basis: z.enum(["recorded", "pairing_guide", "label"]), text: z.string(), sources: sourcesSchema });
const count = z.number().int().min(0);

const outputSchema = z.strictObject({
  asOf: isoTime,
  winesInStock: count,
  /** Wines in stock with at least one recorded fact. */
  winesWithFacts: count,
  understood: z.array(z.string()), notUsed: z.array(z.string()), unclear: z.array(z.string()), didYouMean: z.array(z.string()),
  guide: z.strictObject({ label: z.string(), version: count }).nullable(),
  /** A vintage or size no fitting wine has. When it is not empty, `wines` are the closest ones without it. */
  missing: z.array(z.string()),
  matched: count,
  wines: z.array(z.strictObject({
    packageId: toolUuid, wine: z.string(), sealedPackages: count, openBottles: count,
    foundBy: z.enum(["recorded_facts", "label_only"]), matchedOnLabel: z.array(z.string()),
    reasons: z.array(statementSchema), cautions: z.array(statementSchema),
    conflicts: z.array(z.strictObject({ field: z.enum(FACT_FIELDS), text: z.string(), sources: sourcesSchema })),
    unknown: z.array(z.enum(FACT_FIELDS)), grapesUnclear: z.boolean(),
  })),
  leftOut: z.array(z.strictObject({ reason: z.enum(LEFT_OUT_REASONS), count: z.number().int().min(1), examples: z.array(z.string()).max(MAX_LEFT_OUT_NAMES) })),
});

export type FindWinesInput = z.infer<typeof inputSchema>;
export type FindWinesOutput = z.infer<typeof outputSchema>;

const SOURCE_WORDS: Readonly<Record<WineFactSource["sourceKind"], string>> = {
  owner_label: "label", owner_tasting: "team tasting", producer_document: "producer document",
};

/** Only the kind and date of a source leave the port: its free-text reference stays with the record. */
const sourcesOf = (sources: readonly WineFactSource[]) => sources.map(({ assertionId, sourceKind, observedAt }) => ({ assertionId, sourceKind, observedAt }));

function shownWine(row: FoundWineRow): FindWinesOutput["wines"][number] {
  return {
    packageId: row.packageId, wine: wineLabel(row), sealedPackages: row.sealedPackages, openBottles: row.openBottles,
    foundBy: row.foundBy, matchedOnLabel: [...row.matchedOnLabel],
    reasons: row.reasons.map(({ basis, text, sources }) => ({ basis, text, sources: sourcesOf(sources) })),
    cautions: row.cautions.map(({ basis, text, sources }) => ({ basis, text, sources: sourcesOf(sources) })),
    conflicts: row.conflicts.map(({ field, text, sources }) => ({ field, text, sources: sourcesOf(sources) })),
    unknown: [...row.unknown], grapesUnclear: row.grapesUnclear,
  };
}

/** One ref per recorded fact this wine's statements rest on. */
function factEvidence(wine: FindWinesOutput["wines"][number]): EvidenceRef[] {
  const cited = new Map([...wine.reasons, ...wine.cautions, ...wine.conflicts].flatMap(({ sources }) => sources).map((source) => [source.assertionId, source]));
  return [...cited.values()].map(({ assertionId, sourceKind, observedAt }) =>
    evidenceRef("wine_fact", assertionId, `Recorded from ${SOURCE_WORDS[sourceKind]} · ${wine.wine}`, observedAt));
}

function groupLeftOut(rows: readonly WineLeftOutRow[]): FindWinesOutput["leftOut"] {
  return LEFT_OUT_REASONS.flatMap((reason) => {
    const wines = rows.filter((row) => row.reason === reason);
    return wines.length === 0 ? [] : [{ reason, count: wines.length, examples: wines.slice(0, MAX_LEFT_OUT_NAMES).map(wineLabel) }];
  });
}

/**
 * Wines in stock that answer a dish, style, grape or name, best first. The
 * ranking is the one Discover uses; it runs behind the port. Each statement
 * says what it rests on: a recorded fact, a rule of the pairing guide applied
 * to one, or only the label. A fact nobody recorded stays in `unknown`.
 */
export function findWinesTool(ports: ToolPorts): AgentTool<FindWinesInput, FindWinesOutput> {
  return {
    name: FIND_WINES_TOOL,
    description: "Finds wines in stock here for a dish, style, grape or name, best first, from recorded wine facts. Never name a grape, "
      + "style or pairing no statement gives. basis recorded is a recorded fact; pairing_guide is a general rule applied to one, not a "
      + "tasting; label is only the label. unknown means not recorded: say so. Give each source's kind and date. "
      + "Pass the person's own words as query, with what they rule out. foundBy label_only means no recorded fact confirms the "
      + "request. conflicts are facts the sources disagree about. missing names a vintage or size no fitting wine has: the wines are then "
      + "only the closest. leftOut counts wines in stock that were not listed, and why. " + STOCK_ADVISORY_NOTE + " " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context, input) {
      if (!ports.wineKnowledge) throw new ToolRefusal("unavailable", "Finding wines is not configured.");
      const scope = scopeOf(context);
      const found = await ports.wineKnowledge.findWines(scope, input.query);
      assertScoped(scope, [found, ...found.wines, ...found.leftOut]);

      const evidence = [evidenceRef("stock_read", scope.venueId, `Stock here: ${found.winesInStock} ${found.winesInStock === 1 ? "wine" : "wines"}`, found.observedAt)];
      const wines: FindWinesOutput["wines"] = [];
      for (const row of found.wines.slice(0, Math.min(input.limit ?? DEFAULT_WINES, rowCap(context)))) {
        const wine = shownWine(row), refs = factEvidence(wine);
        // A wine is never shown without every fact it rests on, so the list ends where they no longer fit.
        if (evidence.length + refs.length > TOOL_EVIDENCE_CEILING) break;
        evidence.push(...refs);
        wines.push(wine);
      }
      return {
        data: {
          asOf: found.observedAt, winesInStock: found.winesInStock, winesWithFacts: found.winesWithFacts,
          understood: [...found.understood], notUsed: [...found.notUsed], unclear: [...found.unclear], didYouMean: [...found.didYouMean],
          guide: found.guide === null ? null : { label: found.guide.label, version: found.guide.version },
          missing: [...found.missing], matched: found.wines.length, wines, leftOut: groupLeftOut(found.leftOut),
        },
        evidence,
        truncated: wines.length < found.wines.length,
        read: found.wines.length + found.leftOut.length === 0 ? "empty" : "rows",
      };
    },
  };
}
