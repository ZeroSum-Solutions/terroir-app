import type { AgentContext } from "@/domains/agents/context";
import type { StockGroup } from "@/domains/agents/tools/stock-on-hand";
import type { Answer } from "../follow-up/answer";
import { isYear } from "../follow-up/amounts";
import { foldWords, holdsPhrase, holdsPlace, parseOption, type Option } from "../follow-up/options";
import type { ConfirmWhy } from "../follow-up/questions";
import { extractCountCandidates, groupMatchesEntity, groupName, type CountCandidate } from "../stock-reader";
import type { CountIntentDraft } from "./read-count";
import { openDoubt, readFit, saysOpen, withoutOpen, type Doubt } from "./read-fit";

/** The last six characters shown for a lot or bottle: the only way to tell two deliveries of one wine in one place apart. */
const codeOf = (candidate: CountCandidate) => (candidate.kind === "bottle" ? candidate.bottleId : candidate.lotId).slice(-6);

export function describeCandidate(candidate: CountCandidate): string {
  return candidate.kind === "bottle"
    ? `${groupName(candidate.group)}, ${candidate.group.place} (open bottle ${codeOf(candidate)})`
    : `${groupName(candidate.group)}, ${candidate.group.place} (sealed, delivery ${codeOf(candidate)})`;
}

export const optionOf = (candidate: CountCandidate): Option => parseOption(describeCandidate(candidate));

/** A container's word that is part of this wine's name says nothing about what it comes in: "1 Can Blau". */
const isInKind = (option: Option, { container, unitPhrase }: CountIntentDraft) =>
  container === undefined || option.kind === container || (unitPhrase !== undefined && holdsPhrase(option.name, unitPhrase));

/**
 * The count with what only stock can tell: whether "Bar Left" is a place here
 * and "Red Left" a wine, whether "Case Basse" is a name, and whether "open" is
 * part of one or says what the bottles were. A name counts where it was said to
 * be: a wine in another place never decides what the words mean here.
 */
export function readAgainstStock(groups: readonly StockGroup[], intent: CountIntentDraft): CountIntentDraft {
  const { placeShort, unitPhrase, cases } = intent;
  const names = groups.map((group) => parseOption(groupName(group)).name);
  const isName = (phrase: readonly (string | undefined)[]) => phrase.every((word) => word !== undefined) && names.some((name) => holdsPhrase(name, phrase as string[]));
  let read = intent;
  if (placeShort && !groups.some((group) => holdsPlace(foldWords(group.place), intent.placeTokens))) read = { ...read, placeTokens: placeShort, placeLoose: true };
  if (cases && unitPhrase && isName(unitPhrase)) {
    const withCase = (words: string[]) => (unitPhrase[0] === "case" ? ["case", ...words] : [...words, "case"]);
    read = { ...read, cases: undefined, wineTokens: withCase(read.wineTokens), ...(read.wineShort ? { wineShort: withCase(read.wineShort) } : {}) };
  }

  const options = extractCountCandidates(groups, intent.unit).map(optionOf), { placeTokens } = read;
  const here = options.filter((option) => holdsPlace(option.place, placeTokens));
  const fitting = (from: readonly Option[], wineTokens: string[]) => from.filter((option) => readFit(option, { ...read, wineTokens }) !== null);
  if (read.wineShort) {
    const full = read.wineTokens, short = read.wineShort;
    const hasFull = (from: readonly Option[]) => fitting(from, full).some((option) => option.name.includes(full.at(-1)!));
    if (!hasFull(here) && (fitting(here, short).length > 0 || !hasFull(options))) read = { ...read, wineTokens: short, wineLoose: true };
  }
  if (intent.unit === "sealed" && saysOpen(read.wineTokens)) {
    const words = read.wineTokens, others = fitting(here, withoutOpen(words));
    const byName = fitting(others, words).length;
    const isState = others.length > 0 ? byName === 0
      : words.some((word, at) => saysOpen([word]) && !isName([word, words[at + 1]]) && !isName([words[at - 1], word]));
    if (isState) read = { ...read, opened: true };
    else if (!read.contained && byName < others.length) read = { ...read, openLoose: true };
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
  const fitting = all.flatMap(({ row, option }) => { const read = readFit(option, intent); return read === null ? [] : [{ row, option, doubt: read.doubts[0] ?? null }]; });
  const tier = (...doubts: (Doubt | null)[]) => fitting.filter(({ doubt }) => doubts.includes(doubt));
  const sure = tier(null);
  // A year may be the vintage of one wine and part of another's name, and "magnum" the size of one and part of another's name.
  const named = tier(null, ...(sure.length === 0 || intent.wineTokens.some(isYear) ? ["name_year" as const] : []), ...(sure.length > 0 && intent.wineTokens.includes("magnum") ? ["unnamed" as const] : []));
  const found = [named, tier("bare_number"), tier("magnum", "open", "letter_apart", "other_letter", ...(intent.wineTokens.includes("magnum") ? ["unnamed" as const] : [])), tier("unsure"), tier("unnamed"), tier("place_word")].find((rows) => rows.length > 0) ?? [];

  const placed = found.filter(({ option }) => holdsPlace(option.place, intent.placeTokens));
  // "At Dawn" can be the end of a wine's name, but "the bar" is never part of "Barone".
  const near = placed.length > 0 ? placed : found.filter(({ option }) => intent.placeTokens.every((word) => option.name.includes(word) || option.place.some((held) => word.length > 2 && held.startsWith(word))));
  const inKind = near.filter(({ option }) => isInKind(option, intent));
  const rows = inKind.length > 0 ? inKind : near;

  const onPage = entity ? narrowByEntity(rows, entity) : [];
  const kept = onPage.length > 0 ? onPage : rows;
  return kept.map(({ row, option, doubt }) => ({
    row,
    why: doubt !== null && !(doubt === "unnamed" && onPage.length > 0) ? doubt
      : intent.openLoose ? "open" : intent.wineLoose ? "wine_short" : intent.placeLoose || !holdsPlace(option.place, intent.placeTokens) ? "elsewhere"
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
  const read = readFit(option, intent), doubt = read && openDoubt(option, read, said, listed);
  if (doubt) return doubt;
  if (read && intent.openLoose) return "open";
  // "Turn Right" said in full settles "Turn Left"; "the bar" doesn't.
  if (read && intent.wineLoose && !intent.wineTokens.every((word) => said.some((answer) => answer.phrases.flat().includes(word)))) return "wine_short";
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
