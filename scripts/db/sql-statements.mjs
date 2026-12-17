// A small PostgreSQL lexical scan: the first keyword of each top-level statement.
// It skips quoted strings, quoted identifiers, dollar-quoted bodies and comments
// (including nested block comments), following PostgreSQL 17 §4.1. It does not
// parse SQL; it only finds statement boundaries well enough to ask what each
// top-level statement starts with.

const IDENT_START = /[\p{L}_]/u;
const IDENT_PART = /[\p{L}\p{N}_$]/u;
const TAG_PART = /[\p{L}\p{N}_]/u;

/** Index just past the end of a dollar-quote opening tag at `i`, or -1. */
function dollarTagEnd(sql, i) {
  let j = i + 1;
  if (sql[j] === "$") return j + 1;
  if (!IDENT_START.test(sql[j] ?? "")) return -1;
  while (j < sql.length && TAG_PART.test(sql[j])) j += 1;
  return sql[j] === "$" ? j + 1 : -1;
}

function skipQuoted(sql, i, quote, backslashEscapes) {
  let j = i + 1;
  while (j < sql.length) {
    if (backslashEscapes && sql[j] === "\\") { j += 2; continue; }
    if (sql[j] === quote) {
      if (sql[j + 1] === quote) { j += 2; continue; }
      return j + 1;
    }
    j += 1;
  }
  throw new Error(`unterminated ${quote === "'" ? "string" : "quoted identifier"}`);
}

function skipBlockComment(sql, i) {
  let depth = 0;
  let j = i;
  while (j < sql.length) {
    if (sql.startsWith("/*", j)) { depth += 1; j += 2; continue; }
    if (sql.startsWith("*/", j)) { depth -= 1; j += 2; if (depth === 0) return j; continue; }
    j += 1;
  }
  throw new Error("unterminated block comment");
}

/**
 * The lower-cased first keyword of every top-level statement, in order.
 * @param {string} sql
 * @returns {string[]}
 */
export function topLevelStatementHeads(sql) {
  const heads = [];
  let head = null;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i += 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") { i = skipBlockComment(sql, i); continue; }
    if (ch === ";") {
      if (head !== null) heads.push(head);
      head = null;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) { i += 1; continue; }
    const startsWord = IDENT_START.test(ch) && !IDENT_PART.test(sql[i - 1] ?? " ");
    if (startsWord) {
      let j = i;
      while (j < sql.length && IDENT_PART.test(sql[j])) j += 1;
      const word = sql.slice(i, j);
      // E'...' strings take backslash escapes; other prefixes (U&, B, X, N) do not.
      if (sql[j] === "'" ) {
        head ??= word.toLowerCase();
        i = skipQuoted(sql, j, "'", /^e$/i.test(word));
        continue;
      }
      head ??= word.toLowerCase();
      i = j;
      continue;
    }
    head ??= "";
    if (ch === "'") { i = skipQuoted(sql, i, "'", false); continue; }
    if (ch === '"') { i = skipQuoted(sql, i, '"', false); continue; }
    if (ch === "$" && !IDENT_PART.test(sql[i - 1] ?? " ")) {
      const end = dollarTagEnd(sql, i);
      if (end !== -1) {
        const tag = sql.slice(i, end);
        const close = sql.indexOf(tag, end);
        if (close === -1) throw new Error(`unterminated dollar quote ${tag}`);
        i = close + tag.length;
        continue;
      }
    }
    i += 1;
  }
  if (head !== null && head !== "") heads.push(head);
  return heads;
}
