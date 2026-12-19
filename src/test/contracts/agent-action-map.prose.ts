/**
 * Splits the action map into the lines that carry per-route data (table rows and list items) and every other line.
 * A line counts as data only inside the section whose data it is; anywhere else it is a fixed line, so a heading, a
 * table line or a list item written into the wrong place is caught by the exact pin.
 */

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

const SUBJECT = /\b(rows?|exclusions?|excluded|outside the map)\b/i;
const EFFECT = /\b(clear|clears|cleared|cover|covers|covered)\b/i;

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
