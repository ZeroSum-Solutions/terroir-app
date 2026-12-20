/**
 * Splits the action map into the lines that carry per-route data (table rows and list items) and every other line.
 * A line counts as data only inside the section whose data it is; anywhere else it is a fixed line, so a heading, a
 * table line or a list item written into the wrong place is caught by the exact pin.
 */

import { CLEARING_CONTENTS, type ClearingCase } from "./agent-action-map.clearing";
import type { ActionMapData } from "./agent-action-map.render";

const TABLE_SECTIONS = ["Write actions", "Clearing cases"];
const LIST_SECTIONS = ["Outside the map", "Clearing cases", "Not covered", "Files that name a proposal transport marker"];

export type DataLine = Readonly<{ section: string; kind: "row" | "item"; line: string }>;

export function splitActionMap(text: string): Readonly<{ fixed: string[]; data: DataLine[] }> {
  const fixed: string[] = [];
  const data: DataLine[] = [];
  let section = "";
  let tableLine = 0;
  for (const line of text.split("\n")) {
    tableLine = line.startsWith("|") ? tableLine + 1 : 0;
    if (line.startsWith("## ")) section = line.slice(3);
    if (line.trim() === "") continue;
    // The first two lines of a table are its header and its separator: fixed text, not data.
    if (line.startsWith("|") && tableLine > 2 && TABLE_SECTIONS.includes(section)) data.push({ section, kind: "row", line });
    else if (line.startsWith("- ") && LIST_SECTIONS.includes(section)) data.push({ section, kind: "item", line });
    else fixed.push(line);
  }
  return { fixed, data };
}

// Each side matches every word built on its stem (clears, clearing, clearance, covering, coverage; excludes, excluding),
// not a list of forms. A word that only contains a stem (recover, discover, unclear) does not start at it and is not matched.
const SUBJECT = /\b(rows?\b|exclu\w*|outside the map\b)/i;
const EFFECT = /\b(clear|cover)\w*/i;

/**
 * A drift guard over ordinary wording, not a proof: a line of data outside the Clearing cases table and the Not covered
 * list that names a row or an exclusion together with clearing or covering. One line is checked at a time.
 */
export function clearingWordingHits(data: readonly DataLine[]): string[] {
  return data
    .filter((d) => !(d.section === "Clearing cases" && d.kind === "row") && d.section !== "Not covered")
    .map((d) => d.line)
    .filter((line) => SUBJECT.test(line) && EFFECT.test(line));
}

/** The number of data lines in each section, by kind, keyed "section/kind". */
export function dataLineCounts(data: readonly DataLine[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const d of data) counts[`${d.section}/${d.kind}`] = (counts[`${d.section}/${d.kind}`] ?? 0) + 1;
  return counts;
}

/**
 * The path of every string under `value` that holds a carriage return or a line feed. A line break inside a data string
 * splits one sentence over two rendered lines, so each half meets the word guard alone.
 */
export function lineBreakStrings(value: unknown, at = "data"): string[] {
  if (typeof value === "string") return /[\r\n]/.test(value) ? [at] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => lineBreakStrings(v, `${at}[${i}]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => [...lineBreakStrings(k, `${at} key ${JSON.stringify(k)}`), ...lineBreakStrings(v, `${at}.${k}`)]);
  }
  return [];
}

// Written apart from the renderer, so a renderer that writes a line no entry holds disagrees with this list.
const tick = (text: string) => `\`${text}\``;
const pipes = (text: string) => text.split("|").join("\\|");
const tableRow = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;

function clearingRow(c: ClearingCase): string {
  const o = c.expected;
  const outcome = o.kind === "passes" ? "passes" : o.kind === "fails" ? `fails: ${o.failures.map(tick).join("; ")}` : `throws ${tick(o.code)}`;
  return tableRow([
    pipes(c.label),
    Object.entries(c.files).map(([file, name]) => `${tick(file)}: ${CLEARING_CONTENTS[name].summary}`).join("; "),
    c.rows.length === 0 ? "none" : c.rows.map((r) => `${tick(r.method)} ${tick(r.handler)}`).join("; "),
    c.outside.length === 0 ? "none"
      : c.outside.map((x) => `${tick(x.prefix)} (${x.prefix.endsWith("/") ? "folder" : "file"}${x.reason.trim() === "" ? ", blank reason" : ""})`).join("; "),
    pipes(outcome),
  ]);
}

/**
 * Every data line the action map must hold, in document order: each one the text of its own entry. Comparing this list
 * with the data lines of a render or of the doc catches a line that is swapped for other text, reordered or reworded,
 * which a count per section does not.
 */
export function expectedDataLines(d: ActionMapData): DataLine[] {
  const row = (section: string, line: string): DataLine => ({ section, kind: "row", line });
  const item = (section: string, line: string): DataLine => ({ section, kind: "item", line });
  return [
    ...d.rows.map((r) => row("Write actions", tableRow([
      pipes(r.action), tick(r.handler), r.method, r.changes.join(", "), pipes(r.domainFunction), pipes(r.pages),
      r.assistantCanPropose ? "yes" : "no", r.kinds.map(tick).join(", "), pipes(r.note),
    ]))),
    ...d.outsideTheMap.map((o) => item("Outside the map", `- ${tick(o.prefix)}: ${o.reason}`)),
    ...d.clearingCases.map((c) => row("Clearing cases", clearingRow(c))),
    ...Object.values(CLEARING_CONTENTS).map((c) => item("Clearing cases", `- ${c.summary}: ${tick(JSON.stringify(c.text))}`)),
    ...d.notCovered.map((n) => item("Not covered", `- ${n}`)),
    ...d.proposalTransportUsers.map((u) => item("Files that name a proposal transport marker", `- ${tick(u.file)}: ${u.reason}`)),
  ];
}
