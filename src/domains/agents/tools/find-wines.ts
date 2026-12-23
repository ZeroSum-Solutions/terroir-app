import { z } from "zod";

import { scopeOf } from "./context";
import {
  isoTime, rowCap, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, TOOL_ROW_CEILING, ToolRefusal, toolUuid,
  type AgentTool, type EvidenceRef,
} from "./contract";
import { asksAboutHealthOrDiet, leavesHealthOpen } from "./health-question";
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
  /** Only wines with a bottle already open. Left out, the question itself says: "which open wines". */
  openOnly: z.boolean().optional(),
});

/** "Should I open" asks what to do. "Open wines" asks for bottles that already are. */
const TO_OPEN = /\b(i|we|you|to|should|can|could)\s+open\b/gi;
const OPEN_BOTTLES = /\b(?:already\s+)?open(?:ed)?\b(?!\s+(?:up|to)\b)/i;
const NOT_OPEN = /\b(?:sealed|unopened|closed|not\s+open(?:ed)?)\b/i;
/** Whether a question is only about bottles that are open, and its words without the ones that say so. */
export function readOpenOnly(said: string): { openOnly: boolean; text: string } {
  const text = said.replace(TO_OPEN, "$1"), openOnly = OPEN_BOTTLES.test(text) && !NOT_OPEN.test(text);
  return { openOnly, text: openOnly ? text.replace(OPEN_BOTTLES, " ") : text };
}

const sourcesSchema = z.array(z.strictObject({ assertionId: toolUuid, sourceKind: z.enum(SOURCE_KINDS), observedAt: isoTime }));
const statementSchema = z.strictObject({ basis: z.enum(["recorded", "pairing_guide", "label"]), text: z.string(), sources: sourcesSchema });
const count = z.number().int().min(0);

const outputSchema = z.strictObject({
  asOf: isoTime,
  /** Set when the request was about health or diet, which nothing here records. No wine is listed then. */
  notAnswered: z.enum(["health_or_diet"]).nullable(),
  winesInStock: count,
  /** Wines in stock with at least one recorded fact. */
  winesWithFacts: count,
  understood: z.array(z.string()), notUsed: z.array(z.string()), unclear: z.array(z.string()), didYouMean: z.array(z.string()),
  guide: z.strictObject({ label: z.string(), version: count }).nullable(),
  /** A vintage or size no fitting wine has. When it is not empty, `wines` are the closest ones without it. */
  missing: z.array(z.string()),
  matched: count,
  /** Of all that matched, listed or not: found by the label alone. */
  labelOnly: count,
  /** Of all that matched, listed or not: found by the label alone, or its sources disagree about something asked for. */
  notConfirmed: count,
  /** Of all that matched, listed or not: the pairing guide speaks against it for a dish asked about, and says nothing for it. */
  againstGuide: count,
  /** Set when only open bottles were asked for: how many more wines match but have none open. */
  matchedNotOpen: count.nullable(),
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

const fromGuide = ({ basis }: { basis: string }) => basis === "pairing_guide";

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

/** One ref per recorded fact, however many statements rest on it. */
function factEvidence(wine: string, sources: readonly WineFactSource[]): EvidenceRef[] {
  const cited = new Map(sources.map((source) => [source.assertionId, source]));
  return [...cited.values()].map(({ assertionId, sourceKind, observedAt }) =>
    evidenceRef("wine_fact", assertionId, `Recorded from ${SOURCE_WORDS[sourceKind]} · ${wine}`, observedAt));
}

/** Counts every wine left out, and names a few while `rows` and `refs` last. A name goes only with the facts its reason rests on. */
function groupLeftOut(left: readonly WineLeftOutRow[], room: { rows: number; refs: number }) {
  const evidence: EvidenceRef[] = [];
  let named = 0, cut = false;
  const leftOut = LEFT_OUT_REASONS.flatMap((reason): FindWinesOutput["leftOut"] => {
    const wines = left.filter((row) => row.reason === reason);
    const examples: string[] = [];
    for (const row of wines.slice(0, MAX_LEFT_OUT_NAMES)) {
      const label = wineLabel(row), refs = factEvidence(label, row.sources);
      if (named >= room.rows || evidence.length + refs.length > room.refs) { cut = true; break; }
      named += 1;
      evidence.push(...refs);
      examples.push(label);
    }
    return wines.length === 0 ? [] : [{ reason, count: wines.length, examples }];
  });
  return { leftOut, evidence, cut };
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
    // A live provider is sent the first 400 characters, so the rules on what may be said come first and it stays under that.
    description: "Wines in stock for a dish, style, grape or name. Say only what a statement gives, with its source; unknown means not recorded; "
      + "label_only means no fact confirms it. If notAnswered, suggest no wine: staff check the label or producer. missing: wines are only the closest. "
      + "If truncated, never call counts or lists complete. Stock is advisory. query: the person's own words, with what they rule out.",
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context, input) {
      if (!ports.wineKnowledge) throw new ToolRefusal("unavailable", "Finding wines is not configured.");
      const scope = scopeOf(context);
      const asked = readOpenOnly(input.query), openOnly = input.openOnly ?? asked.openOnly;
      const found = await ports.wineKnowledge.findWines(scope, (openOnly && asked.text.trim()) || input.query);
      assertScoped(scope, [found, ...found.wines, ...found.leftOut]);

      const evidence = [evidenceRef("stock_read", scope.venueId, `Stock here: ${found.winesInStock} ${found.winesInStock === 1 ? "wine" : "wines"}`, found.observedAt)];
      const about = { asOf: found.observedAt, winesInStock: found.winesInStock, winesWithFacts: found.winesWithFacts };
      if (asksAboutHealthOrDiet(input.query) || leavesHealthOpen(input.query, found)) {
        return {
          data: {
            ...about, notAnswered: "health_or_diet", understood: [], notUsed: [], unclear: [], didYouMean: [], guide: null, missing: [],
            matched: 0, labelOnly: 0, notConfirmed: 0, againstGuide: 0, matchedNotOpen: null, wines: [], leftOut: [],
          },
          evidence, truncated: false, read: "rows",
        };
      }
      const matches = openOnly ? found.wines.filter((row) => row.openBottles > 0) : found.wines;
      const cap = rowCap(context), wines: FindWinesOutput["wines"] = [];
      for (const row of matches.slice(0, Math.min(input.limit ?? DEFAULT_WINES, cap))) {
        const wine = shownWine(row), refs = factEvidence(wine.wine, [...wine.reasons, ...wine.cautions, ...wine.conflicts].flatMap(({ sources }) => sources));
        // A wine is never shown without every fact it rests on, so the list ends where they no longer fit.
        if (evidence.length + refs.length > TOOL_EVIDENCE_CEILING) break;
        evidence.push(...refs);
        wines.push(wine);
      }
      const left = groupLeftOut(found.leftOut, { rows: cap - wines.length, refs: TOOL_EVIDENCE_CEILING - evidence.length });
      evidence.push(...left.evidence);
      return {
        data: {
          ...about, notAnswered: null,
          understood: [...found.understood], notUsed: [...found.notUsed], unclear: [...found.unclear], didYouMean: [...found.didYouMean],
          guide: found.guide === null ? null : { label: found.guide.label, version: found.guide.version },
          missing: [...found.missing], matched: matches.length,
          labelOnly: matches.filter((row) => row.foundBy === "label_only").length,
          notConfirmed: matches.filter((row) => row.foundBy === "label_only" || row.conflicts.length > 0).length,
          againstGuide: matches.filter((row) => row.cautions.some(fromGuide) && !row.reasons.some(fromGuide)).length,
          matchedNotOpen: openOnly ? found.wines.length - matches.length : null,
          wines, leftOut: left.leftOut,
        },
        evidence,
        truncated: wines.length < matches.length || left.cut,
        read: found.wines.length + found.leftOut.length === 0 ? "empty" : "rows",
      };
    },
  };
}
