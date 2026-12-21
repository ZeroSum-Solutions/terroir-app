import type { AgentEntity } from "@/domains/agents/context";
import type { StockGroup, StockOnHandOutput } from "@/domains/agents/tools/stock-on-hand";
import type { StockIntent } from "./parse-intent";
import { filterStockGroups, type StockTurnResult } from "./stock-reader";

const MAX_DISPLAYED_GROUPS = 25;
const MAX_ANSWER_CHARS = 6500;

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function clampAnswer(text: string): string {
  if (text.length <= MAX_ANSWER_CHARS) return text;
  const suffix = "\n...(truncated to fit reply limit)";
  return text.slice(0, MAX_ANSWER_CHARS - suffix.length) + suffix;
}

function formatOmittedLine(shownCount: number, totalCount: number): string {
  const omitted = totalCount - shownCount;
  return `...and ${plural(omitted, "more group")} omitted from this display (showing ${shownCount} of ${totalCount}; narrow by wine or place to see specific items).`;
}

function formatGroupLine(group: StockGroup): string {
  if (group.coverage === "complete") {
    const openDetail = group.openBottles > 0 ? ` (${group.openRemainingMl} ml remaining)` : "";
    return `- ${group.wine} @ ${group.place}: ${plural(group.sealedPackages, "sealed package")}, ${plural(group.openBottles, "open bottle")}${openDetail} [coverage: complete]`;
  }
  const bounds: string[] = [];
  if (group.sealedPackagesAtLeast !== undefined) bounds.push(`at least ${plural(group.sealedPackagesAtLeast, "sealed package")}`);
  if (group.openBottlesAtLeast !== undefined) bounds.push(`at least ${plural(group.openBottlesAtLeast, "open bottle")}`);
  const summary = bounds.length > 0 ? bounds.join(", ") : "lower bound only";
  return `- ${group.wine} @ ${group.place}: ${summary} [coverage: lower_bound — ${group.reason}]`;
}

function formatUncountedNote(uncounted: StockOnHandOutput["uncountedBottles"]): string | null {
  if (!uncounted) return null;
  if (uncounted.count === null) {
    return "Outside visible places: tracked bottles at places this read does not cover could not be counted.";
  }
  return `Outside visible places: ${plural(uncounted.count, "tracked bottle")} at places this read does not cover (not included in active-place figures).`;
}

function formatCoverageFooter(output: StockOnHandOutput, groups: readonly StockGroup[], truncated: boolean): string[] {
  const notes: string[] = [];
  const hasPartial = groups.some((group) => group.coverage === "partial");
  const uncountedNote = formatUncountedNote(output.uncountedBottles);
  if (uncountedNote) notes.push(uncountedNote);
  if (hasPartial || truncated) {
    notes.push("Coverage: lower_bound (some records or uncovered places were omitted, so no full venue total is implied).");
  } else {
    notes.push(`Coverage: complete for active_places (as of ${output.asOf}).`);
  }
  return notes;
}

/** Builds a grounded answer directly from the returned `stock_on_hand` result. */
export function formatStockAnswer(
  stock: Exclude<StockTurnResult, { status: "none" }>,
  intent: StockIntent,
  entity?: AgentEntity,
): string {
  if (stock.status === "refused") {
    const detail = stock.note ? `: ${stock.note}` : "";
    return clampAnswer(`Stock lookup was refused (${stock.code})${detail}. Nothing was read.`);
  }
  if (stock.status === "error") {
    return clampAnswer(`Stock lookup failed (${stock.error}). Nothing was read.`);
  }

  const { output, truncated } = stock;
  const isFiltered = intent.wineTokens.length > 0 || intent.placeTokens.length > 0 || (intent.isThisRef && entity !== undefined);

  if (output.groups.length === 0) {
    const lines = [`No stock was found at active places (scope: ${output.coverageScope}, as of ${output.asOf}).`];
    const uncounted = formatUncountedNote(output.uncountedBottles);
    if (uncounted) lines.push(uncounted);
    return clampAnswer(lines.join("\n"));
  }

  const matched = filterStockGroups(output.groups, intent.wineTokens, intent.placeTokens, { entity, isThisRef: intent.isThisRef });
  if (matched.length === 0) {
    const filterTerms = [...intent.wineTokens, ...intent.placeTokens].join(" ");
    const label = filterTerms ? ` matching "${filterTerms}"` : "";
    const lines = [`No stock records${label} appeared in the active-place read (scope: ${output.coverageScope}, as of ${output.asOf}).`];
    const uncounted = formatUncountedNote(output.uncountedBottles);
    if (uncounted) lines.push(uncounted);
    if (truncated) lines.push("Coverage: lower_bound (the stock read was truncated, so omitted records may exist).");
    return clampAnswer(lines.join("\n"));
  }

  const headerLines: string[] = [];
  const headerScope = isFiltered ? `matching records, scope: ${output.coverageScope}` : `scope: ${output.coverageScope}`;
  headerLines.push(`Stock on hand (${headerScope}, as of ${output.asOf}):`);

  if (!isFiltered && output.totalsAtActivePlaces && !truncated) {
    const totals = output.totalsAtActivePlaces;
    const openDetail = totals.openBottles > 0 ? ` (${totals.openRemainingMl} ml remaining)` : "";
    headerLines.push(
      `Totals at active places: ${plural(totals.sealedPackages, "sealed package")}, ${plural(totals.openBottles, "open bottle")}${openDetail} across ${plural(totals.groups, "group")}.`,
    );
  }

  const footerLines = formatCoverageFooter(output, matched, truncated);
  const shownLines: string[] = [];
  const displayCap = Math.min(matched.length, MAX_DISPLAYED_GROUPS);

  for (let i = 0; i < displayCap; i += 1) {
    const line = formatGroupLine(matched[i]);
    const nextShown = shownLines.length + 1;
    const omittedNotice = nextShown < matched.length ? [formatOmittedLine(nextShown, matched.length)] : [];
    const candidate = [...headerLines, ...shownLines, line, ...omittedNotice, ...footerLines].join("\n");
    if (candidate.length > MAX_ANSWER_CHARS) break;
    shownLines.push(line);
  }

  const lines = [...headerLines, ...shownLines];
  if (shownLines.length < matched.length) {
    lines.push(formatOmittedLine(shownLines.length, matched.length));
  }
  lines.push(...footerLines);
  return clampAnswer(lines.join("\n"));
}
