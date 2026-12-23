import type { AgentContext } from "@/domains/agents/context";
import type { StockGroup } from "@/domains/agents/tools/stock-on-hand";
import { isYear } from "../follow-up/amounts";
import { foldWords, parseOption, type Option } from "../follow-up/options";
import type { ConfirmWhy } from "../follow-up/questions";
import { extractCountCandidates, groupMatchesEntity, groupName, type CountCandidate } from "../stock-reader";
import type { CountIntentDraft } from "./read-count";

/** The last six characters shown for a lot or bottle: the only way to tell two deliveries of one wine in one place apart. */
const codeOf = (candidate: CountCandidate) => (candidate.kind === "bottle" ? candidate.bottleId : candidate.lotId).slice(-6);

export function describeCandidate(candidate: CountCandidate): string {
  return candidate.kind === "bottle"
    ? `${groupName(candidate.group)}, ${candidate.group.place} (open bottle ${codeOf(candidate)})`
    : `${groupName(candidate.group)}, ${candidate.group.place} (sealed, delivery ${codeOf(candidate)})`;
}

export const optionOf = (candidate: CountCandidate): Option => parseOption(describeCandidate(candidate));

/** Whether a place holds every word that was said, with a number or a letter next to the word it was said with: "Bin 2" is not "Bin 1, Rack 2". */
export function holdsPlace(place: readonly string[], said: readonly string[]): boolean {
  return said.every((word, at) => (at > 0 && /^(?:\p{N}+|[a-z])$/u.test(word)
    ? place.some((held, index) => held === word && place[index - 1] === said[at - 1])
    : place.includes(word)));
}

/** Why a wine that fits what was said still needs a yes. `sure`: every word is a word of its name, or its vintage or size. */
type Fit = "sure" | Extract<ConfirmWhy, "name_year" | "unsure" | "place_word" | "unnamed">;

/** How the words that were said fit one wine. Null when one of them is no part of it. */
export function fitOf(option: Option, { wineTokens, volumeMl }: Pick<CountIntentDraft, "wineTokens" | "volumeMl">): Fit | null {
  if (volumeMl !== undefined && option.volumeMl !== volumeMl) return null;
  let named = false, begun = false, placed = false, year = false;
  for (const word of wineTokens) {
    if (option.vintage === word || (word === "unknown" && option.vintageUnknown)) continue;
    if (option.name.includes(word)) {
      if (isYear(word)) year = true;
      else named = true;
    } else if (/^\p{N}+$/u.test(word) && option.volumeMl === Number(word)) continue;
    else if (option.place.includes(word)) placed = true;
    else if (word.length > 2 && option.name.some((held) => held.startsWith(word))) begun = true;
    else return null;
  }
  return placed ? "place_word" : begun ? "unsure" : year ? "name_year" : named ? "sure" : "unnamed";
}

export type CountMatch = {
  row: CountCandidate;
  /** What has to be said yes to before this is counted, or null when what was said settles it. */
  why: ConfirmWhy | null;
};

/**
 * The stock a first message can be about, with every word accounted for.
 * Whole words come before the start of one, and words that are only in a place
 * never stand for a wine. The page names the wine only when the person didn't.
 */
export function matchCount(groups: readonly StockGroup[], intent: CountIntentDraft, entity: AgentContext["screen"]["entity"]): CountMatch[] {
  const all = extractCountCandidates(groups, intent.unit).map((row) => ({ row, option: optionOf(row) }));
  const fitting = all.flatMap(({ row, option }) => { const fit = fitOf(option, intent); return fit === null ? [] : [{ row, option, fit }]; });
  const tier = (...fits: Fit[]) => fitting.filter(({ fit }) => fits.includes(fit));
  const sure = tier("sure");
  // A year may be the vintage of one wine and part of another's name.
  const named = sure.length > 0 && !intent.wineTokens.some(isYear) ? sure : tier("sure", "name_year");
  const found = [named, tier("unsure"), tier("unnamed"), tier("place_word")].find((rows) => rows.length > 0) ?? [];

  const placed = found.filter(({ option }) => holdsPlace(option.place, intent.placeTokens));
  // "At Dawn" can be the end of a wine's name, but "the bar" is never part of "Barone".
  const near = placed.length > 0 ? placed : found.filter(({ option }) => intent.placeTokens.every((word) => option.name.includes(word) || option.place.some((held) => word.length > 2 && held.startsWith(word))));
  const inKind = near.filter(({ option }) => intent.container === undefined || option.kind === intent.container);
  const rows = inKind.length > 0 ? inKind : near;

  const onPage = entity ? narrowByEntity(rows, entity) : [];
  const kept = onPage.length > 0 ? onPage : rows;
  return kept.map(({ row, option, fit }) => ({
    row,
    why: fit !== "sure" && !(fit === "unnamed" && onPage.length > 0) ? fit
      : !holdsPlace(option.place, intent.placeTokens) ? "elsewhere"
        : intent.container !== undefined && option.kind !== intent.container ? "differs" : null,
  }));
}

function narrowByEntity<R extends { row: CountCandidate }>(rows: readonly R[], entity: NonNullable<AgentContext["screen"]["entity"]>): R[] {
  const bottle = entity.kind === "bottle" ? rows.filter(({ row }) => row.kind === "bottle" && row.bottleId === entity.id.toLowerCase()) : [];
  return bottle.length > 0 ? bottle : rows.filter(({ row }) => groupMatchesEntity(row.group, entity));
}

/** Whether words that were said are in no name, place or vintage here at all. */
export const isUnheard = (groups: readonly StockGroup[], word: string) =>
  !groups.some((group) => foldWords(`${group.wine} ${group.place}`).some((held) => (/^\p{N}+$/u.test(word) ? held === word : held.startsWith(word))));
