import { holdsDigits, type Option } from "../follow-up/options";
import { isYear } from "./tokens";
import { amountIn, type Statement } from "./statement";
import { readAgainst, type Amount } from "./unused";

/** A count or a delivery with the answers that were given to it. */
export type Asked = {
  statement: Statement;
  /** The line that was picked, as it was listed. */
  picked?: string;
  /** The amount that was given when it was asked for. */
  answered?: Amount;
};

export type Settled<R> =
  | { kind: "one"; row: R }
  | { kind: "many"; rows: R[] }
  /** Part of what was said is nothing of any wine's here. `row`: the one that comes closest. */
  | { kind: "left"; words: string[]; row: R }
  | { kind: "unnamed" | "none" | "gone" };

export const amountOf = ({ statement, answered }: Asked): Amount | undefined =>
  (answered ? { value: answered.value, unit: answered.unit ?? (statement.amount?.unit === "ml" ? "ml" : null) } : statement.amount);

/**
 * The one wine that everything said is about. It is run last, on the original
 * words and on this turn's records, so a card always holds all that was said.
 */
export function settle<R>(rows: readonly R[], optionOf: (row: R) => Option, isOnPage: (row: R) => boolean, asked: Asked): Settled<R> {
  const { tokens } = asked.statement, amount = amountOf(asked) ?? amountIn(asked.statement);
  const read = rows.map((row) => {
    const option = optionOf(row), isPicked = option.label === asked.picked, isPointed = isPicked || (asked.picked === undefined && isOnPage(row));
    return { row, isPicked, isPointed, ...readAgainst(tokens, option, { amount, isPointed }) };
  });
  const about = asked.picked === undefined ? read : read.filter((one) => one.isPicked);
  if (about.length === 0) return { kind: asked.picked === undefined ? "none" : "gone" };
  const whole = about.filter((one) => one.left.length === 0), fitting = whole.filter((one) => one.isNamed || one.isPointed);
  if (fitting.length > 0) {
    // The page and a place's own name only choose between wines that everything fits.
    const exact = fitting.some((one) => one.isPlace) ? fitting.filter((one) => one.isPlace) : fitting;
    const kept = exact.some((one) => one.isPointed) ? exact.filter((one) => one.isPointed) : exact, [{ row, doubtful, isPicked }] = kept;
    if (kept.length > 1) return { kind: "many", rows: kept.map((one) => one.row) };
    return doubtful && !isPicked ? { kind: "left", words: [doubtful], row } : { kind: "one", row };
  }
  if (whole.length > 0) return { kind: "unnamed" };
  const size = (words: readonly string[]) => words.join(" ").split(" ").length;
  const [closest] = about.filter((one) => one.isNamed || one.isPointed).sort((one, other) => size(one.left) - size(other.left));
  return closest ? { kind: "left", words: closest.left, row: closest.row } : { kind: "none" };
}

const NOUNS = { bottle: "bottles", can: "cans", keg: "kegs", bag_in_box: "boxes" } as const;

/** Why an answer can't be the amount of this wine, or null when it can. A number that may be the wine's own needs its unit. */
export function amountRefused({ answered, statement }: Asked, option: Option): string | null {
  if (!answered || answered.unit === "case" || answered.unit === "package") return null;
  const own = statement.amount?.unit === "ml" ? "ml" : NOUNS[option.kind], { value, unit } = answered;
  if (unit !== null) return unit === (own === "ml" ? "ml" : option.kind) ? null : `This one is counted in ${own}.`;
  const isPart = isYear(String(value)) || option.volumeMl === value || option.name.some((word) => holdsDigits(word, String(value)));
  return isPart ? `“${value}” could also be the wine’s name, vintage or size. If it is the amount, say “${value} ${own}”.` : null;
}

export const quoted = (words: readonly string[]) => words.map((word) => `“${word}”`).join(" and ");
