import { identifies, type Answer } from "./answer";
import { holdsPhrase, isMagnumSize, type Option } from "./options";
import type { ConfirmWhy, UnusedWhy } from "./questions";

/** An answer and what it was said in reply to. Words only: every row still comes from this turn's read. */
export type FollowUp = {
  /** What the last reply named. */
  listed: readonly Option[];
  /** The last reply left some matches out. */
  cut: boolean;
  /** How many the last reply said matched, when it could not read them all. */
  matched?: number;
  /** Null when only an amount was asked for and given. */
  answer: Answer | null;
  /** Answers from before that still count. */
  earlier: readonly Answer[];
  /** Labels the person said no to. */
  refused: readonly string[];
  /** The one line they said no to, in words that fit it. It is only ever shown again. */
  doubted?: string;
  /** The line they said yes to when it was shown. Nothing else stands without the checks below it. */
  accepted?: string;
  /** The answer changed the amount and nothing else. */
  amended: boolean;
};

export type Lead = "which" | UnusedWhy;
export type Choice<T> =
  /** `sure`: the person said yes to this very line, so it stands whatever they said first. */
  | { kind: "one"; row: T; sure: boolean }
  | { kind: "confirm"; row: T; why: ConfirmWhy }
  | { kind: "which"; rows: T[]; lead: Lead }
  | { kind: "none" };

/** `spots`: "cellar" may be in a name. `loose`: the start of a word is enough. `named`: a year may be in a name. */
type Mode = { spots?: boolean; loose?: boolean; named?: boolean };

function fits(option: Option, answer: Answer, mode: Mode): boolean {
  if (answer.label !== undefined) return option.label === answer.label;
  const words = [...option.name, ...option.place];
  return answer.vintages.every((year) => (year === "unknown" ? option.vintageUnknown : option.vintage === year || (mode.named === true && option.name.includes(year))))
    && (answer.volumeMl === undefined || option.volumeMl === answer.volumeMl)
    && (answer.kind === undefined || option.kind === answer.kind)
    && answer.codes.every((code) => option.code === code)
    && answer.places.every((place) => holdsPhrase(option.place, place))
    && answer.spots.every((spot) => option.place.includes(spot) || (mode.spots === true && option.name.includes(spot)))
    && answer.phrases.every((phrase) => holdsPhrase(option.name, phrase) || holdsPhrase(option.place, phrase) || (phrase.length === 1 && isMagnumSize(option, phrase[0]))
      || (mode.loose === true && phrase.length === 1 && phrase[0].length > 2 && words.some((word) => word.startsWith(phrase[0]))))
    && (answer.not === undefined || !fits(option, answer.not, { spots: true, named: true }));
}

type Row<T> = { row: T; option: Option };

function select<R extends { option: Option }>(rows: readonly R[], answers: readonly Answer[], mode: Mode = {}): R[] {
  return answers.reduce<R[]>((left, answer) => {
    // "Cellar" is the cellar wherever a place has that name; only then can it be part of a wine's.
    const placed = left.filter(({ option }) => fits(option, answer, mode));
    return placed.length > 0 ? placed : left.filter(({ option }) => fits(option, answer, { ...mode, spots: true }));
  }, [...rows]);
}

/** The one listed wine the answer points at by itself: its line sent back, a yes to it, or an amount for the only one named. */
export function pinned({ listed, cut, answer, accepted }: FollowUp): Option | undefined {
  if (answer?.label !== undefined) return listed.find((option) => option.label === answer.label);
  if (answer !== null && identifies(answer)) return undefined;
  return listed.length === 1 && !cut && (answer === null || listed[0].label === accepted) ? listed[0] : undefined;
}

/** The listed wines the answer fits. */
export const listedFits = (listed: readonly Option[], answer: Answer): Option[] =>
  select(listed.map((option) => ({ option })), [answer]).map(({ option }) => option);

/**
 * Settles which of this turn's rows an answer means. One is taken only when the
 * last reply named it, the answer points at it and no other row fits as well.
 * Anything less is shown for a yes, or asked about again: the records may have
 * changed since the reply.
 */
export function choose<T>(pool: readonly T[], optionOf: (row: T) => Option, follow: FollowUp): Choice<T> {
  const { answer, earlier, listed, cut, accepted } = follow;
  const all: Row<T>[] = pool.map((row) => ({ row, option: optionOf(row) }));
  const live = all.filter(({ option }) => !follow.refused.includes(option.label));
  const named = new Set(listed.map((option) => option.label));
  const onList = live.filter(({ option }) => named.has(option.label));
  const base = cut ? live : onList;
  const one = ({ row, option }: Row<T>): Choice<T> => ({ kind: "one", row, sure: option.label === accepted });
  const settle = (rows: readonly Row<T>[], why: ConfirmWhy, lead: Lead = "which"): Choice<T> =>
    (rows.length === 0 ? { kind: "none" } : rows.length === 1 ? { kind: "confirm", row: rows[0].row, why } : { kind: "which", rows: rows.map(({ row }) => row), lead });
  const unused = (rows: readonly Row<T>[], lead: UnusedWhy) => settle(rows, lead, lead);

  if (answer?.problem) return unused(base.length > 0 ? base : live, answer.problem);
  if (!answer || !identifies(answer)) {
    const before = base.length > 0 ? base : select(live, earlier);
    const rows = before.length > 0 ? before : live;
    const label = rows[0]?.option.label;
    if (rows.length === 1 && listed.length === 1 && !cut && named.has(label) && (answer === null || label === accepted)) return one(rows[0]);
    return settle(rows, !named.has(label) ? "unlisted" : follow.amended ? "amount" : "left");
  }

  const strict = select(base, cut ? [...earlier, answer] : [answer]);
  if (strict.length > 0) {
    // A row the last reply didn't have, or a wine with that year in its name, may be the one that was meant.
    const answers = [...earlier, answer];
    const fitting = new Set([...strict, ...select(live, answers), ...(answer.vintages.length > 0 ? select(live, answers, { named: true }) : [])]);
    const rows = live.filter((row) => fitting.has(row));
    if (rows.length > 1) return settle(rows, "left");
    if (!named.has(rows[0].option.label)) return settle(rows, "unlisted");
    // Two listed wines fitted and one has gone since, or the rest were ruled out: the one that is left was not picked.
    const alone = answer.not === undefined && (cut || listedFits(listed, answer).length === 1);
    return alone ? one(rows[0]) : settle(rows, "left");
  }

  for (const answers of [[...earlier, answer], [answer]]) {
    const other = select(live, answers);
    if (other.length > 0) return settle(other, "unlisted");
  }
  const near = base.length > 0 ? base : live;
  // "The bottles in the bar" where the bar has a keg: the place picks it, and the container needs a yes.
  const inAnyKind = { ...answer, kind: undefined };
  const otherKind = answer.kind !== undefined && identifies(inAnyKind) ? select(near, [inAnyKind]) : [];
  if (otherKind.length > 0) return settle(otherKind, "differs");
  const again = all.filter(({ option }) => option.label === follow.doubted);
  if (again.length > 0) return settle(again, "refused");
  if (answer.vintages.length > 0) {
    const inName = select(near, [answer], { named: true });
    const undated = select(near, [{ ...answer, vintages: [] }]).filter(({ option }) => option.vintageUnknown);
    const rows = near.filter((row) => inName.includes(row) || undated.includes(row));
    if (rows.length > 0) return settle(rows, inName.length > 0 ? "name_year" : "unrecorded", inName.length > 0 ? "which" : "again");
  }
  const begun = select(near, [answer], { loose: true });
  if (begun.length > 0) return settle(begun, "unsure");
  return unused(onList.length > 0 ? onList : live, "again");
}
