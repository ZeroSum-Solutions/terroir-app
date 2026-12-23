import type { AgentContext } from "@/domains/agents/context";
import type { StockGroup } from "@/domains/agents/tools/stock-on-hand";
import type { Answer } from "../follow-up/answer";
import { isYear } from "../follow-up/amounts";
import { foldWords, holdsPhrase, holdsPlace, isMagnum, parseOption, type Option } from "../follow-up/options";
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

/** Why a wine that fits what was said still needs a yes. `sure`: every word is a word of its name, or its vintage or size. */
type Fit = "sure" | Extract<ConfirmWhy, "name_year" | "bare_number" | "unsure" | "place_word" | "unnamed">;

type Said = Pick<CountIntentDraft, "wineTokens" | "volumeMl" | "letters">;

/** "Cuvée A" is not "A Mano, Cuvée B": a letter stands beside the word it was said with. */
const holdsLetters = ({ name }: Option, letters: CountIntentDraft["letters"] = []) => letters.every(({ word, before, after, article }) => {
  if (article && !name.some((held) => /^[a-z]$/.test(held))) return true;
  const around = [before, after].filter((beside) => beside !== undefined && name.includes(beside));
  return name.includes(word) && (around.length === 0 || (before !== undefined && holdsPhrase(name, [before, word])) || (after !== undefined && holdsPhrase(name, [word, after])));
});

/** Whether the name has another number after the word this one was said after: "Bin 750" is not Bin 389, whatever its size. */
const hasOtherNumber = (name: readonly string[], before: string | undefined, word: string) =>
  before !== undefined && !holdsPhrase(name, [before, word]) && name.some((held, at) => name[at - 1] === before && /^\p{N}+$/u.test(held) && !isYear(held));

/** How the words that were said fit one wine, and which of them only start a word of its name. Null when one of them is no part of it. */
function readFit(option: Option, { wineTokens, volumeMl, letters }: Said): { fit: Fit; begun: string[] } | null {
  if ((volumeMl !== undefined && option.volumeMl !== volumeMl) || !holdsLetters(option, letters)) return null;
  const begun: string[] = [];
  let named = false, placed = false, year = false, bare = false;
  for (const [at, word] of wineTokens.entries()) {
    if (option.vintage === word || (word === "unknown" && option.vintageUnknown) || /^[a-z]$/.test(word)) continue;
    const isNumber = /^\p{N}+$/u.test(word);
    if (isNumber && !isYear(word) && hasOtherNumber(option.name, wineTokens[at - 1], word)) return null;
    if (option.name.includes(word) || (isMagnum(option, word) && option.name.includes("magnum"))) {
      if (isYear(word)) year = true;
      else named = true;
    } else if (isMagnum(option, word)) continue;
    // "Chablis 750" may be its size, or a wine of another name.
    else if (isNumber && option.volumeMl === Number(word)) bare ||= option.name.includes(wineTokens[at - 1]);
    else if (option.place.includes(word)) placed = true;
    else if (word.length > 2 && option.name.some((held) => held.startsWith(word))) begun.push(word);
    else return null;
  }
  const letter = letters?.some(({ article }) => !article) ?? false;
  return { fit: placed ? "place_word" : begun.length > 0 ? "unsure" : year ? "name_year" : bare ? "bare_number" : named || letter ? "sure" : "unnamed", begun };
}

/** A container's word that is part of this wine's name says nothing about what it comes in: "1 Can Blau". */
const isInKind = (option: Option, { container, unitPhrase }: CountIntentDraft) =>
  container === undefined || option.kind === container || (unitPhrase !== undefined && holdsPhrase(option.name, unitPhrase));

/**
 * The count with what only stock can tell: whether "Bar Left" is a place here,
 * whether "Case Basse" is a name, and whether "open" is part of one or says
 * what the bottles were.
 */
export function readAgainstStock(groups: readonly StockGroup[], intent: CountIntentDraft): CountIntentDraft {
  const { placeShort, unitPhrase, cases } = intent;
  const names = groups.map((group) => parseOption(groupName(group)).name);
  const isName = (phrase: readonly (string | undefined)[]) => phrase.every((word) => word !== undefined) && names.some((name) => holdsPhrase(name, phrase as string[]));
  let read = intent;
  if (placeShort && !groups.some((group) => holdsPlace(foldWords(group.place), intent.placeTokens))) read = { ...read, placeTokens: placeShort, placeLoose: true };
  if (cases && unitPhrase && isName(unitPhrase)) read = { ...read, cases: undefined, wineTokens: unitPhrase[0] === "case" ? ["case", ...read.wineTokens] : [...read.wineTokens, "case"] };
  if (intent.unit === "sealed") {
    const isState = (word: string, at: number) => /^open(?:ed)?$/.test(word) && !isName([word, intent.wineTokens[at + 1]]) && !isName([intent.wineTokens[at - 1], word]);
    if (intent.wineTokens.some(isState)) read = { ...read, opened: true };
  }
  return read;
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
  const fitting = all.flatMap(({ row, option }) => { const read = readFit(option, intent); return read === null ? [] : [{ row, option, fit: read.fit }]; });
  const tier = (...fits: Fit[]) => fitting.filter(({ fit }) => fits.includes(fit));
  const sure = tier("sure");
  // A year may be the vintage of one wine and part of another's name.
  const named = sure.length > 0 && !intent.wineTokens.some(isYear) ? sure : tier("sure", "name_year");
  const found = [named, tier("bare_number"), tier("unsure"), tier("unnamed"), tier("place_word")].find((rows) => rows.length > 0) ?? [];

  const placed = found.filter(({ option }) => holdsPlace(option.place, intent.placeTokens));
  // "At Dawn" can be the end of a wine's name, but "the bar" is never part of "Barone".
  const near = placed.length > 0 ? placed : found.filter(({ option }) => intent.placeTokens.every((word) => option.name.includes(word) || option.place.some((held) => word.length > 2 && held.startsWith(word))));
  const inKind = near.filter(({ option }) => isInKind(option, intent));
  const rows = inKind.length > 0 ? inKind : near;

  const onPage = entity ? narrowByEntity(rows, entity) : [];
  const kept = onPage.length > 0 ? onPage : rows;
  return kept.map(({ row, option, fit }) => ({
    row,
    why: fit !== "sure" && !(fit === "unnamed" && onPage.length > 0) ? fit
      : intent.placeLoose || !holdsPlace(option.place, intent.placeTokens) ? "elsewhere"
        : isInKind(option, intent) ? null : "differs",
  }));
}

/**
 * What the first message left open about a wine that an answer has since
 * picked, unless the answer settles that very thing. "The bar" says nothing
 * about boxes or bottles; "the 2020" does settle which year was meant.
 */
export function doubtLeft(option: Option, intent: CountIntentDraft, said: readonly Answer[], listed: boolean): ConfirmWhy | null {
  if (said.some((answer) => answer.label === option.label || (option.code !== undefined && answer.codes.includes(option.code)))) return null;
  const read = readFit(option, intent);
  const words = said.flatMap((answer) => answer.phrases.flat()).filter((word) => option.name.includes(word));
  if (read?.fit === "unsure" && !read.begun.every((begun) => words.some((word) => word.startsWith(begun)))) return "unsure";
  if (read?.fit === "bare_number" && !said.some((answer) => answer.volumeMl !== undefined && answer.volumeMl === option.volumeMl)) return "bare_number";
  const years = said.flatMap((answer) => answer.vintages);
  if (read?.fit === "name_year" && !years.some((year) => year === option.vintage || (year === "unknown" && option.vintageUnknown))) return "name_year";
  // A question about the amount names the wine only once the page or the words settled it.
  if (said.length === 0 && (read?.fit === "place_word" || (read?.fit === "unnamed" && !listed))) return read.fit;
  if (!isInKind(option, intent) && !said.some((answer) => answer.kind === option.kind)) return "differs";
  return null;
}

function narrowByEntity<R extends { row: CountCandidate }>(rows: readonly R[], entity: NonNullable<AgentContext["screen"]["entity"]>): R[] {
  const bottle = entity.kind === "bottle" ? rows.filter(({ row }) => row.kind === "bottle" && row.bottleId === entity.id.toLowerCase()) : [];
  return bottle.length > 0 ? bottle : rows.filter(({ row }) => groupMatchesEntity(row.group, entity));
}

/** Whether words that were said are in no name, place or vintage here at all. */
export const isUnheard = (groups: readonly StockGroup[], word: string) =>
  !groups.some((group) => foldWords(`${group.wine} ${group.place}`).some((held) => (/^\p{N}+$/u.test(word) ? held === word : held.startsWith(word))));
