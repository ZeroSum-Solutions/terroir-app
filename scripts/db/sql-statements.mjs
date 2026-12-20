// The first keyword of each top-level statement, read through the shared scanner
// (sql-lexer.mjs) with psql's character classes. It does not parse SQL; it only finds
// statement boundaries well enough to ask what each top-level statement starts with.
import { BLANK, lexSql, lineAt } from "./sql-lexer.mjs";

// A name character in a Unicode-class reading: a letter, a digit, `_` or `$` (tested per
// UTF-16 unit, so half of a surrogate pair is neither).
const NAME_START = /[\p{L}_]/u;
const NAME_PART = /[\p{L}\p{N}_$]/u;
const TAG_PART_UNICODE = /[\p{L}\p{N}_]/u;

/**
 * Why the heads refuse a shape where a Unicode-class reading (\s blanks, \p{L} and \p{N}
 * names, no dollar quote right after a name character) would part from psql's classes,
 * or null. psql reads every non-ASCII character as a name character, and a dollar quote
 * or an E'' string wherever a token starts. Such a shape is refused, not read one way:
 * - a statement's first word with a non-ASCII character that is not a letter or digit
 *   (a no-break space, U+2028, a combining mark, a symbol), or that starts with a digit;
 * - such a character inside a word right before a `$` that opens a dollar quote in the
 *   Unicode-class reading (`x×$$`, `x×$a$`; `x×$1` reads the same either way), or right
 *   before a final `e` that precedes a quote (`x×e'...'`);
 * - such a character in a dollar-quote tag, or a tag that starts with a non-ASCII digit;
 * - a dollar quote that opens right after a digit or a `$`;
 * - an E'' string whose prefix follows a `$`.
 * A backslash is read as a code character here: transactionControlIn refuses a psql
 * meta-command before the heads are asked for.
 */
/** Whether the Unicode-class reading opens a dollar quote at the `$` at `at` (tested per UTF-16 unit). */
function unicodeTagAt(sql, at) {
  let j = at + 1;
  if (sql[j] === "$") return true;
  if (!NAME_START.test(sql[j] ?? "")) return false;
  while (j < sql.length && TAG_PART_UNICODE.test(sql[j])) j += 1;
  return sql[j] === "$";
}

function classProblem(sql, span, isHead) {
  if (span.kind === "word") {
    const units = sql.slice(span.start, span.end).split("");
    const odd = units.map((unit, k) => (NAME_PART.test(unit) ? -1 : k)).filter((k) => k >= 0);
    if (isHead && (odd.length || !NAME_START.test(units[0]))) return "a statement's first word that starts with a non-ASCII digit or holds a non-ASCII character that is not a letter or digit";
    if (odd.some((k) => units[k + 1] === "$" && unicodeTagAt(sql, span.start + k + 1))) return "a non-ASCII character that is not a letter or digit right before $";
    if (odd.includes(units.length - 2) && /e/i.test(units.at(-1)) && sql[span.end] === "'") return "a non-ASCII character that is not a letter or digit right before E''";
  }
  if (span.kind === "dollar") {
    const inner = span.tag.slice(1, -1).split("");
    if (inner.length && (!NAME_START.test(inner[0]) || !inner.every((unit) => TAG_PART_UNICODE.test(unit)))) {
      return `a dollar-quote tag ${NAME_START.test(inner[0]) ? "with a non-ASCII character that is not a letter or digit" : "that starts with a non-ASCII character that is not a letter"}`;
    }
    if (/[0-9$]/.test(sql[span.start - 1] ?? "")) return "a dollar quote right after a digit or a dollar sign";
  }
  if (span.kind === "string" && span.prefix === "e" && sql[span.prefixAt - 1] === "$") return "an E'' string right after a dollar sign";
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
  const { spans, unterminated } = lexSql(sql, { meta: false });
  const heads = [];
  let head = null;
  let next = 0;
  for (let i = sql[0] === "\ufeff" ? 1 : 0; i < sql.length;) {
    const span = spans[next]?.start === i ? spans[next++] : null;
    if (span) {
      const problem = classProblem(sql, span, head === null);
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
