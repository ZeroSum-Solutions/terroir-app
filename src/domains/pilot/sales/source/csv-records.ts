export type Separator = "," | ";";
/**
 * One record of the file. `row` and `lastRow` are lines of the file, with the first line as 1. They differ only when a
 * quoted value holds a line break. A stray quote mark looks exactly like that and joins several sales into one record,
 * so such a record is always `broken` and its range covers every line in it: none goes missing without a word.
 * A spreadsheet shows a value with a line break as one row, so its row numbers can be lower after such a record.
 */
export type CsvRecord = { row: number; lastRow: number; cells: string[]; broken: string | null };

const UNCLOSED = "A quote mark is opened and never closed, so the columns can't be told apart. Close it or remove it.";
const AFTER_QUOTE = "There is text after a closing quote mark, so the columns can't be told apart. Put the whole value inside the quotes.";
const MANY_LINES = "A value in quote marks runs over more than one line, so separate sales may have been joined. Remove the stray quote mark, or put the value on one line.";

/**
 * Some exports start with a line such as "sep=;" that tells a spreadsheet how to split the columns. It is not a heading or a sale.
 * Only a tab, a mark or a symbol can be a separator, so "sep=a" is an ordinary first line.
 */
export function separatorLine(text: string): { mark: string; length: number } | null {
  const match = /^("?)sep=([\t\p{P}\p{S}])\1[,; \t]*(?:\r\n|\n|\r|$)/iu.exec(text);
  return match ? { mark: match[2], length: match[0].length } : null;
}

/** A quote opens only at the start of a value; anywhere else it is an ordinary character, as in 5" pour. */
export function* csvRecords(text: string, separator: Separator): Generator<CsvRecord> {
  const preamble = separatorLine(text);
  let index = preamble?.length ?? 0;
  let row = preamble ? 2 : 1;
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
    if (innerLines > 0) broken ??= MANY_LINES;
    cells.push(cell);
    index += text[index] === "\r" && text[index + 1] === "\n" ? 2 : 1;
    const lastRow = row + innerLines;
    yield { row, lastRow, cells, broken };
    row = lastRow + 1;
  }
}

export const isBlankRecord = (record: CsvRecord) => !record.broken && record.cells.every((cell) => cell.trim() === "");
