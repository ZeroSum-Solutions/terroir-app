import { GUIDED_DEMO_HELP_TEXT } from "@/adapters/agents/demo-model";

/**
 * Reads a guided answer as facts. Every line is matched from its start to its
 * end, so nothing the person is told goes past the scorer: a line of no known
 * shape comes back as `unread: <line>`, which no case expects.
 */
const N = "(\\d{1,3}(?:,\\d{3})+|\\d+)";
const plain = (n: string) => n.replaceAll(",", "");
type Shape = readonly [line: RegExp, facts: (...found: string[]) => string[]];
const whole = (pattern: string) => new RegExp(`^${pattern}$`);
const literal = (text: string) => text.replace(/[.?*+^$()[\]{}|\\]/g, "\\$&");
const says = (text: string, fact: string): Shape => [whole(literal(text)), () => [fact]];
const OWNER = "Ask the restaurant’s owner if you need it.";

/** `<producer> · <wine> · <year> · <size> ml`: the whole label is the wine, so another year or size of one name is another wine. */
const LABEL = "(.+ · .+ · (?:\\d{4}|NV) · [\\d,]+ ml)";

/**
 * How an answer ends when it shows no figures: refused, not found, not read, or
 * a question back. Each is the product's own sentence, whole, so a claim of the
 * opposite never matches. The question tails with "Answer with" and the wine on
 * its own line are the ones the assistant asks once it takes short answers.
 */
const ENDINGS: readonly Shape[] = [
  [whole("Nothing on record here matches “([^”]+)”\\."), (asked) => [`no stock matches ${asked}`]],
  says("There’s no stock on record here.", "no stock on record"),
  says("Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment.", "stock not read"),
  says(`Looking up wines is not assigned to you here, so stock can’t be shown. ${OWNER}`, "not allowed to see stock"),
  [whole(`No deliveries were recorded in the last ${N} days\\.`), (days) => [`no deliveries in ${days} days`]],
  says(`Looking up wines is not assigned to you here, so deliveries can’t be shown. ${OWNER}`, "not allowed to see deliveries"),
  says("There’s nothing to compare yet. No committed closing count session was found for this venue, so closing-shift reconciliation is unavailable.", "nothing to compare"),
  says("Sales that aren’t matched to a wine couldn’t be checked.", "unmatched sales not checked"),
  says(`Your account can’t compare counts here. ${OWNER}`, "not allowed to compare counts"),
  [whole("Nothing on your wine list matches “([^”]+)”, so no delivery was prepared\\. Check the name or vintage, or add the wine to your list first\\."), (asked) => [`not on the wine list: ${asked}`]],
  says(`Receiving is not assigned to you here, so a delivery can’t be prepared. ${OWNER}`, "not allowed to receive"),
  [whole("More than one wine matches “([^”]+)”\\. Which one arrived\\? (?:Say it again with the vintage and bottle size|Answer with more of its name, its vintage or its size):"), (asked) => [`asks which ${asked} arrived`]],
  [whole(`That’s ${LABEL}\\. Cases hold different numbers, so say how many bottles arrived\\.`), (label) => ["asks how many bottles arrived", `${label}: offered`]],
  says("Cases hold different numbers, so say how many bottles arrived. The wine is:", "asks how many bottles arrived"),
  [whole("More than one matches\\. Which one did you count\\? (?:Say it again with the wine, vintage and place|Answer with the vintage, the place or the code in brackets):"), () => ["asks which was counted"]],
  says("No sealed stock here matches that, so no count was prepared. Ask what’s in stock to see the names and places.", "no stock to count"),
  says(`Counting is not assigned to you here, so a count can’t be prepared. ${OWNER}`, "not allowed to count"),
  says("OK, no count was prepared.", "count dropped"),
];

const TIME = "[A-Z][a-z]{2} \\d{1,2}(?:, \\d{4})?, \\d{1,2}:\\d{2} [AP]M";
/** "in the last 30 days", "last week (Jun 8 to Jun 14, UTC)" */
const WHEN = "in the last (?:\\d+ days|24 hours)|(?:since )?(?:today|yesterday|(?:this|last) (?:week|month|year)) \\([^()]+\\)";
/** Lines about the whole answer. */
const SUMMARIES: readonly Shape[] = [
  [whole(`${N} sealed and ${N} open, with ${N} ml left in (?:it|them)\\.`), (sealed, open, left) => [`all: ${sealed} sealed`, `all: ${open} open`, `all: ${left} ml left`]],
  [whole(`${N} sealed and ${N} open(?: in all)?\\.`), (sealed, open) => [`all: ${sealed} sealed`, `all: ${open} open`]],
  [whole(`${N} (sealed|open) in all\\.`), (n, state) => [`all: ${n} ${state}`]],
  [whole(`${N} wines? of ${N} differs? between the counts on (${TIME})(?: UTC)? and (${TIME})(?: UTC)?\\.`), (some, all, from, to) => [`all: ${some} of ${all} differ, ${from} to ${to}`]],
  [whole(`${N} (?:delivery|deliveries) (${WHEN})(?:, with ${N} received in all)?\\.`), (count, when, received) => [`all: ${count} delivered ${when}`, ...(received === undefined ? [] : [`all: ${received} received`])]],
];

const AMOUNTS: readonly Shape[] = [
  [whole(`${N} sealed`), (n) => [`${n} sealed`]],
  [whole(`${N} open \\(${N} ml left\\)`), (n, left) => [`${n} open`, `${left} ml left`]],
];
const DIFFERENCE: readonly Shape[] = [
  [whole(`: ${N} ml (short|over)\\. Expected ${N} ml, counted ${N} ml\\.`), (n, way, expected, counted) => [`${way === "short" ? "-" : "+"}${n} ml`, `expected ${expected} ml`, `counted ${counted} ml`]],
];
/** Indented lines go on about the difference above them. */
const CAUSES: readonly Shape[] = [
  [whole(`  May be ([^:]+): ${N} ml\\.`), (cause, n) => [`may be ${cause}, ${n} ml`]],
  [whole(`  Not explained yet: ${N} ml\\.`), (n) => [`not explained ${n} ml`]],
];

const WINE_LINE = new RegExp(`^- ${LABEL}(.*)$`);
const OPTION = /^, (Rack \d+) \((sealed, delivery [0-9a-f]{6}|open bottle [0-9a-f]{6})\)$/;
/** The synthetic world's places. */
const PLACE = /^Rack \d+$/;
const DAY = new RegExp(`^(${TIME})(?: UTC)?( \\(taken back, not counted\\))?$`);
const BARE_COUNT = whole(`: ${N}`);

/** The facts of the first shape that fits the whole text, or null. A wine's label keeps its commas: it is a name. */
function read(shapes: readonly Shape[], text: string): string[] | null {
  for (const [shape, facts] of shapes) {
    const match = shape.exec(text);
    if (match) return facts(...match.slice(1).map((found) => (/^[\d,]+$/.test(found) ? plain(found) : found)));
  }
  return null;
}

const HELP = GUIDED_DEMO_HELP_TEXT.split("\n"), INVITATION = HELP.at(-1)!;
const EXAMPLES = /“[^”]+” or “[^”]+”/.exec(INVITATION)?.[0] ?? "";
const INVITATIONS = [INVITATION, ...EXAMPLES.split(" or ").map((one) => INVITATION.replace(EXAMPLES, one))];
/** The product's own help, or its lines without the ones this person cannot use. Nothing else may be in it. */
function isHelp(text: string): boolean {
  const lines = text.split("\n");
  return lines[0] === HELP[0] && INVITATIONS.includes(lines.at(-1)!) && lines.slice(0, -1).every((line) => HELP.includes(line));
}

type Heading = { line: string; kind: "place" | "day"; at: string; takenBack: boolean; used: boolean };

/** What one wine's line says after its label, under its heading. */
function wineFacts(label: string, rest: string, heading: Heading | null): string[] | null {
  const about = (facts: string[] | null) => facts?.map((fact) => `${label}${heading?.at ?? ""}: ${fact}`) ?? null;
  if (heading?.kind === "place") {
    if (!rest.startsWith(": ")) return null;
    const parts = rest.slice(2).split(", ").map((part) => read(AMOUNTS, part));
    return parts.some((part) => part === null) ? null : about(parts.flatMap((part) => part!));
  }
  if (heading?.kind === "day") {
    const count = BARE_COUNT.exec(rest);
    return count && about([`${plain(count[1])} ${heading.takenBack ? "taken back" : "received"}`]);
  }
  if (rest === "") return about(["offered"]);
  const option = OPTION.exec(rest);
  return option ? [`${label} at ${option[1]}: offered, ${option[2]}`] : about(read(DIFFERENCE, rest));
}

/**
 * Every fact of a guided answer, sorted. A figure carries its wine by whole
 * label, its place or day, its role and its sign, such as
 * `Sample Estate · Synthetic Reserve · 2019 · 750 ml at Rack 1: 4 sealed`.
 */
export function factsIn(text: string): string[] {
  if (isHelp(text)) return ["help"];
  const facts: string[] = [];
  let heading: Heading | null = null, wine: string | null = null;
  const closeBlock = () => {
    if (heading && !heading.used) facts.push(`unread: ${heading.line}`);
    heading = null; wine = null;
  };
  for (const line of text.split("\n")) {
    if (line === "") { closeBlock(); continue; }
    const day = DAY.exec(line);
    if (day || PLACE.test(line)) {
      closeBlock();
      heading = { line, kind: day ? "day" : "place", at: day ? ` on ${day[1]}` : ` at ${line}`, takenBack: day?.[2] !== undefined, used: false };
      continue;
    }
    const labelled = WINE_LINE.exec(line);
    let found: string[] | null;
    if (labelled) {
      wine = labelled[1];
      found = wineFacts(wine, labelled[2], heading);
      if (heading) (heading as Heading).used = true;
    } else if (line.startsWith("  ")) {
      const about: string | null = wine;
      found = about === null ? null : read(CAUSES, line)?.map((fact) => `${about}: ${fact}`) ?? null;
    } else {
      wine = null;
      found = heading ? null : read(SUMMARIES, line) ?? read(ENDINGS, line);
    }
    facts.push(...(found ?? [`unread: ${line}`]));
  }
  closeBlock();
  return facts.sort();
}
