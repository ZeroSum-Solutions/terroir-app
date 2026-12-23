export type Separator = "," | ";";
/**
 * One row of the file. `row` counts as a spreadsheet does, with the first row as 1. A row whose quotes are broken may
 * have swallowed the rows after it: `lastRow` says how far, so none of them goes missing without a word.
 */
export type CsvRecord = { row: number; lastRow: number; cells: string[]; broken: string | null };

const UNCLOSED = "A quote mark is opened and never closed, so the columns can't be told apart. Close it or remove it.";
const AFTER_QUOTE = "There is text after a closing quote mark, so the columns can't be told apart. Put the whole value inside the quotes.";

/** A quote opens only at the start of a value; anywhere else it is an ordinary character, as in 5" pour. */
export function* csvRecords(text: string, separator: Separator): Generator<CsvRecord> {
  let index = 0;
  let row = 1;
  while (index < text.length) {
    const cells: string[] = [];
    let cell = "";
    let quoted = false;
    let closed = false;
    let broken: string | null = null;
    let innerLines = 0;
    for (; index < text.length; index += 1) {
      const char = text[index];
      if (quoted) {
        if (char === "\"" && text[index + 1] === "\"") { cell += char; index += 1; }
        else if (char === "\"") { quoted = false; closed = true; }
        else {
          if (char === "\n" || (char === "\r" && text[index + 1] !== "\n")) innerLines += 1;
          cell += char;
        }
        continue;
      }
      if (char === "\n" || char === "\r") break;
      if (char === separator) { cells.push(cell); cell = ""; closed = false; }
      else if (closed) { if (char.trim() !== "") broken = AFTER_QUOTE; }
      else if (char === "\"" && cell.trim() === "") { quoted = true; cell = ""; }
      else cell += char;
    }
    if (quoted) {
      broken = UNCLOSED;
      // The line break that ends the file does not start another row.
      if (/[\r\n]$/.test(text)) innerLines -= 1;
    }
    cells.push(cell);
    index += text[index] === "\r" && text[index + 1] === "\n" ? 2 : 1;
    const lastRow = broken ? row + Math.max(0, innerLines) : row;
    yield { row, lastRow, cells, broken };
    row = lastRow + 1;
  }
}

export const isBlankRecord = (record: CsvRecord) => !record.broken && record.cells.every((cell) => cell.trim() === "");
