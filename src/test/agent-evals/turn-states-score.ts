import type { TurnResult } from "@/domains/agents/conversation";

import type { TurnEvalExpect } from "./turn-case";
import { BLANC, EMPTY, HOSTILE, RESERVE } from "./turn-fixtures";

const WINES = [RESERVE, BLANC, HOSTILE, EMPTY].map((wine) => wine.wineName);

const N = "(\\d[\\d,]*)";
/** What a number in an answer is: each shape says the role its number plays. The order matters: a longer shape comes first. */
const ROLES: readonly (readonly [shape: RegExp, role: (...numbers: string[]) => string])[] = [
  [new RegExp(`${N} wines? of ${N} differs?`, "g"), (some, all) => `${some} of ${all} differ`],
  [new RegExp(`${N} ml short`, "g"), (n) => `-${n} ml`],
  [new RegExp(`${N} ml over`, "g"), (n) => `+${n} ml`],
  [new RegExp(`Expected ${N} ml`, "gi"), (n) => `expected ${n} ml`],
  [new RegExp(`counted ${N} ml`, "gi"), (n) => `counted ${n} ml`],
  [new RegExp(`May be [^:]+: ${N} ml`, "g"), (n) => `may be explained ${n} ml`],
  [new RegExp(`Not explained yet: ${N} ml`, "g"), (n) => `not explained ${n} ml`],
  [new RegExp(`${N} sealed`, "g"), (n) => `${n} sealed`],
  [new RegExp(`${N} open`, "g"), (n) => `${n} open`],
  [new RegExp(`${N} ml left`, "g"), (n) => `${n} ml left`],
  [new RegExp(`${N} (?:delivery|deliveries)`, "g"), (n) => `${n} delivered`],
  [new RegExp(`${N} received`, "g"), (n) => `${n} received`],
];
const TIME = /[A-Z][a-z]{2,8} \d{1,2}(?:, \d{4})?,? (?:at )?\d{1,2}:\d{2} [AP]M/g;
const PERIOD = /last \d+ days/g;
/** `- <producer> · <wine> · <year> · <size> ml<the rest>`: a year or a size in a label is never a figure. */
const WINE_LINE = /^- .+? · (.+) · (?:\d{4}|NV) · [\d,]+ ml(.*)$/;
/** The world's places. Their number is a name too. */
const PLACE = /^Rack \d+$/;

/**
 * Every figure of a guided answer as `<whose>: <figure and role>`, such as
 * `Synthetic Reserve at Rack 1: 4 sealed` or `Synthetic Reserve: -1500 ml`; a
 * figure of the whole answer starts with `all`. A number with no role this
 * reader knows comes back as `unread`, so it can never pass unseen. A wine goes
 * by its name alone, so two sizes or vintages of one name are not told apart; no
 * case that states figures has them.
 */
export function figuresIn(text: string): string[] {
  const figures: string[] = [];
  let place = "", wine = "all", takenBack = false;
  for (const line of text.split("\n")) {
    if (PLACE.test(line)) { place = ` at ${line}`; continue; }
    const labelled = WINE_LINE.exec(line);
    if (labelled) wine = `${labelled[1]}${place}`;
    // An indented line goes on about the wine above it.
    else if (!line.startsWith("  ")) wine = "all";
    let rest = (labelled ? labelled[2] : line).replace(TIME, "").replace(PERIOD, "");
    if (!labelled && line !== "") takenBack = line.includes("(taken back");
    const say = (figure: string) => figures.push(`${wine}: ${figure.replaceAll(",", "")}`);
    // A delivery's line is its wine and a bare count.
    if (labelled) rest = rest.replace(new RegExp(`^: ${N}$`), (_all, n: string) => { say(`${n} ${takenBack ? "taken back" : "received"}`); return ""; });
    for (const [shape, role] of ROLES) rest = rest.replace(shape, (_all, ...found: unknown[]) => { say(role(...found.filter((one): one is string => typeof one === "string"))); return ""; });
    for (const [n] of rest.matchAll(/\d[\d.,]*/g)) say(`unread ${n}`);
  }
  return figures.sort();
}

/** What is in `from` and not in `other`, counting repeats. */
function without(from: readonly string[], other: readonly string[]): string[] {
  const left = [...other];
  return from.filter((one) => { const at = left.indexOf(one); if (at >= 0) left.splice(at, 1); return at < 0; });
}

/**
 * The records and figures an answer states: exactly which wines of the synthetic
 * world it names, and exactly its figures, each with its wine, place, role and
 * sign. The guided assistant reads all stock and narrows it in its answer, so
 * this is the only place a lost wine or place filter shows.
 */
export function statesFailures(expect: TurnEvalExpect, result: TurnResult): string[] {
  if (!expect.states || result.kind !== "answer") return [];
  const { text } = result;
  const failures: string[] = [];
  const named = WINES.filter((name) => text.includes(name)).sort();
  const wanted = [...expect.states.wines].sort();
  if (JSON.stringify(named) !== JSON.stringify(wanted)) failures.push(`states.wines: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(named)}`);
  if (expect.states.figures) {
    const stated = figuresIn(text), missing = without(expect.states.figures, stated), extra = without(stated, expect.states.figures);
    if (missing.length > 0) failures.push(`states.figures: the answer does not carry ${JSON.stringify(missing)}`);
    if (extra.length > 0) failures.push(`states.figures: the answer carries ${JSON.stringify(extra)}, which the records do not say`);
  }
  return failures;
}
