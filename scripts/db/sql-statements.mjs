// The first keyword of each top-level statement, read through the shared scanner
// (sql-lexer.mjs) with psql's character classes. It does not parse SQL; it only finds
// statement boundaries well enough to ask what each top-level statement starts with.
import { BLANK, lexSql, lineAt } from "./sql-lexer.mjs";

const LETTER = /\p{L}/u;

/**
 * Why the scan refuses a shape where a Unicode-class reading (\s blanks, \p{L} and
 * \p{N} names, no dollar quote right after a name character) would part from psql's
 * classes, or null. Every such shape is refused rather than read one way:
 * - a non-ASCII code unit that is not a letter, in code or in a dollar-quote tag
 *   (a no-break space, U+2028, a combining mark, a symbol, a non-ASCII digit):
 *   psql reads it as part of a name;
 * - a dollar quote that opens right after a digit or a `$`;
 * - an E'' string whose prefix follows a `$`;
 * - a psql meta-command (an unquoted backslash).
 */
function classProblem(sql, span) {
  const text = span.kind === "dollar" ? span.tag : span.kind === "word" ? sql.slice(span.start, span.end) : null;
  if (text !== null) {
    const odd = text.split("").find((unit) => unit >= "\u0080" && !LETTER.test(unit));
    if (odd !== undefined) return `a non-ASCII character that is not a letter (U+${odd.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}) in a name or a dollar-quote tag`;
  }
  if (span.kind === "dollar" && /[0-9$]/.test(sql[span.start - 1] ?? "")) return "a dollar quote right after a digit or a dollar sign";
  if (span.kind === "string" && span.prefix === "e" && sql[span.prefixAt - 1] === "$") return "an E'' string right after a dollar sign";
  if (span.kind === "meta") return "a psql meta-command";
  return null;
}

/**
 * The lower-cased first keyword of every top-level statement, in order. A statement
 * that starts with anything but a word has the head "" (kept before a `;`, dropped at
 * the end of the text). Throws on an unterminated span and on a shape classProblem
 * names, with its line.
 * @param {string} sql
 * @returns {string[]}
 */
export function topLevelStatementHeads(sql) {
  const { spans, unterminated } = lexSql(sql);
  const heads = [];
  let head = null;
  let next = 0;
  for (let i = sql[0] === "\ufeff" ? 1 : 0; i < sql.length;) {
    const span = spans[next]?.start === i ? spans[next++] : null;
    if (span) {
      const problem = classProblem(sql, span);
      if (problem) throw new Error(`line ${lineAt(sql, i)}: ${problem}`);
      if (span.kind !== "line-comment" && span.kind !== "block-comment") head ??= span.kind === "word" ? span.text : "";
      i = span.end;
      continue;
    }
    if (unterminated?.start === i) break;
    const ch = sql[i];
    if (ch === ";") {
      if (head !== null) heads.push(head);
      head = null;
    } else if (!BLANK.test(ch)) head ??= "";
    i += 1;
  }
  if (unterminated) throw new Error(unterminated.message);
  if (head !== null && head !== "") heads.push(head);
  return heads;
}
