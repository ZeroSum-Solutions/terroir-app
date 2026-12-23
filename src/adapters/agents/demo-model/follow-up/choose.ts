import { identifies, type Answer } from "./answer";
import { holdsPhrase, type Option } from "./options";
import type { ConfirmWhy } from "./questions";

/** An answer and what it was said in reply to. Words only: every row still comes from this turn's read. */
export type FollowUp = {
  /** What the last reply named. */
  listed: readonly Option[];
  /** The last reply left some matches out. */
  cut: boolean;
  /** Null when only an amount was asked for and given. */
  answer: Answer | null;
  /** Answers from before that still count. */
  earlier: readonly Answer[];
  /** Labels the person said no to. */
  refused: readonly string[];
};

export type Choice<T> =
  /** `sure`: the person said yes to this very line, so it stands whatever they said first. */
  | { kind: "one"; row: T; sure: boolean }
  | { kind: "confirm"; row: T; why: ConfirmWhy }
  | { kind: "which"; rows: T[]; lead: "which" | "again" | "unclear" }
  | { kind: "none" };

function fits(option: Option, answer: Answer, spotsAreNames: boolean, loose: boolean): boolean {
  if (answer.label !== undefined) return option.label === answer.label;
  const words = [...option.name, ...option.place];
  return answer.vintages.every((year) => (year === "unknown" ? option.vintageUnknown : option.vintage === year || option.name.includes(year)))
    && (answer.volumeMl === undefined || option.volumeMl === answer.volumeMl)
    && (answer.kind === undefined || option.kind === answer.kind)
    && answer.codes.every((code) => option.code === code)
    && answer.places.every((place) => holdsPhrase(option.place, place))
    && answer.spots.every((spot) => option.place.includes(spot) || (spotsAreNames && option.name.includes(spot)))
    && answer.phrases.every((phrase) => holdsPhrase(option.name, phrase) || holdsPhrase(option.place, phrase)
      || (loose && phrase.length === 1 && phrase[0].length > 2 && words.some((word) => word.startsWith(phrase[0]))));
}

type Row<T> = { row: T; option: Option };

function select<R extends { option: Option }>(rows: readonly R[], answers: readonly Answer[], loose = false): R[] {
  return answers.reduce<R[]>((left, answer) => {
    // "Cellar" is the cellar wherever a place has that name; only then can it be part of a wine's.
    const placed = left.filter(({ option }) => fits(option, answer, false, loose));
    return placed.length > 0 ? placed : left.filter(({ option }) => fits(option, answer, true, loose));
  }, [...rows]);
}

/** The one listed wine the answer points at by itself: its line sent back, or a yes to the only one shown. */
export function pinned({ listed, cut, answer }: FollowUp): Option | undefined {
  if (answer?.label !== undefined) return listed.find((option) => option.label === answer.label);
  const agreed = answer === null || (answer.yes && !answer.no && !identifies(answer));
  return agreed && listed.length === 1 && !cut ? listed[0] : undefined;
}

/** The listed wines the answer fits. */
export const listedFits = (follow: Pick<FollowUp, "listed">, answer: Answer): Option[] =>
  select(follow.listed.map((option) => ({ option })), [answer]).map(({ option }) => option);

/**
 * Settles which of this turn's rows an answer means. One is taken only when the
 * last reply named it and the answer points at it alone. Anything less is shown
 * for a yes, or asked about again: the records may have changed since the reply.
 */
export function choose<T>(pool: readonly T[], optionOf: (row: T) => Option, follow: FollowUp): Choice<T> {
  const { answer, earlier, listed, cut } = follow;
  const live: Row<T>[] = pool.map((row) => ({ row, option: optionOf(row) })).filter(({ option }) => !follow.refused.includes(option.label));
  const named = new Set(listed.map((option) => option.label));
  const onList = live.filter(({ option }) => named.has(option.label));
  const base = cut ? live : onList;
  const which = (rows: readonly Row<T>[], lead: "which" | "again" | "unclear"): Choice<T> =>
    (rows.length > 0 ? { kind: "which", rows: rows.map(({ row }) => row), lead } : { kind: "none" });
  const settle = (rows: readonly Row<T>[], why: ConfirmWhy, lead: "which" | "again" = "which"): Choice<T> =>
    (rows.length === 1 ? { kind: "confirm", row: rows[0].row, why } : which(rows, lead));

  if (answer?.unclear) return which(base.length > 0 ? base : live, "unclear");
  if (!answer || !identifies(answer)) {
    const before = base.length > 0 ? base : select(live, earlier);
    const rows = before.length > 0 ? before : live;
    const agreed = answer === null || (answer.yes && !answer.no);
    if (rows.length === 1 && agreed && listed.length === 1 && !cut && named.has(rows[0].option.label)) return { kind: "one", row: rows[0].row, sure: true };
    return settle(rows, named.has(rows[0]?.option.label) ? "left" : "unlisted");
  }

  const strict = select(base, cut ? [...earlier, answer] : [answer]);
  if (strict.length === 1) {
    // Two listed wines fitted and one has gone since: the one that is left was not picked.
    const alone = cut || listedFits(follow, answer).length === 1;
    return alone && named.has(strict[0].option.label) ? { kind: "one", row: strict[0].row, sure: answer.label !== undefined } : settle(strict, alone ? "unlisted" : "left");
  }
  if (strict.length > 1) return which(strict, "which");

  for (const answers of [[...earlier, answer], [answer]]) {
    const other = select(live, answers);
    if (other.length > 0) return settle(other, "unlisted");
  }
  const near = base.length > 0 ? base : live;
  if (answer.vintages.length > 0) {
    const undated = select(near, [{ ...answer, vintages: [] }]).filter(({ option }) => option.vintageUnknown);
    if (undated.length > 0) return settle(undated, "unrecorded", "again");
  }
  const begun = select(near, [answer], true);
  if (begun.length > 0) return settle(begun, "unsure");
  return which(onList.length > 0 ? onList : live, "again");
}
