// The one PostgreSQL span scanner of the database scripts. The migration checks
// (migrations.mjs), the statement heads (sql-statements.mjs) and the forward-suite
// preflight (sql-suite-plain.mjs) all read SQL through lexSql. It does not parse
// SQL: it finds the spans that hide text from a statement scan (comments, strings,
// quoted identifiers, dollar-quoted bodies, psql meta-command lines) and the words
// in between, with psql's character classes.

// psql's and the server's lexer classes (psqlscan.l, scan.l): every byte at or above
// 0x80 is an identifier character, and only these six are blanks. Indexing is by
// UTF-16 unit, and every unit of a non-ASCII character is at or above U+0080.
export const IDENT_START = /[A-Za-z_\u0080-\uffff]/;
export const IDENT_PART = /[A-Za-z_\u0080-\uffff0-9$]/;
export const TAG_PART = /[A-Za-z_\u0080-\uffff0-9]/;
export const BLANK = /[ \t\n\r\f\v]/;

/** An unterminated span. `kind` is string, identifier, comment or dollar; `tag` is the dollar tag. */
export class UnterminatedSpan extends Error {
  constructor(kind, start, tag) {
    const what = { string: "string", identifier: "quoted identifier", comment: "block comment", dollar: `dollar quote ${tag}` }[kind];
    super(`unterminated ${what}`);
    Object.assign(this, { kind, start, tag });
  }
}

/**
 * Index just past a quoted span that opens at `i`. `escapes` reads a backslash as
 * escaping the next character (E'' strings). In a string without escapes, `diverge`
 * is told about every quote that follows an odd run of backslashes: the one place
 * where the reading with standard_conforming_strings off (escapes in every '' string)
 * ends the string elsewhere.
 */
function quotedEnd(sql, i, quote, escapes, diverge) {
  let backslashes = 0;
  for (let j = i + 1; j < sql.length; j += 1) {
    if (escapes && sql[j] === "\\") { j += 1; continue; }
    if (sql[j] === "\\") { backslashes += 1; continue; }
    if (sql[j] === quote && backslashes % 2 === 1) diverge?.(j);
    backslashes = 0;
    if (sql[j] !== quote) continue;
    if (sql[j + 1] !== quote) return j + 1;
    j += 1;
  }
  throw new UnterminatedSpan(quote === "'" ? "string" : "identifier", i);
}

function blockCommentEnd(sql, i) {
  let depth = 0;
  for (let j = i; j < sql.length;) {
    if (sql.startsWith("/*", j)) { depth += 1; j += 2; continue; }
    if (sql.startsWith("*/", j)) { depth -= 1; j += 2; if (depth === 0) return j; continue; }
    j += 1;
  }
  throw new UnterminatedSpan("comment", i);
}

/**
 * The opening tag of a dollar-quoted body at `i`, or "" when `$` opens none ($1, a
 * lone $). The scanner reaches a `$` only at a token start (an identifier, x$y
 * included, is consumed whole), so `1$$` opens a quote here as it does in psql.
 */
function dollarTag(sql, i) {
  let j = i + 1;
  if (sql[j] !== "$") {
    if (!IDENT_START.test(sql[j] ?? "")) return "";
    while (j < sql.length && TAG_PART.test(sql[j])) j += 1;
    if (sql[j] !== "$") return "";
  }
  return sql.slice(i, j + 1);
}

/**
 * Every span of `sql`, in text order, as { kind, start, end } plus:
 * - word: an identifier or keyword in code (`text` lower-cased);
 * - line-comment (ends before LF or CR, as in psql), block-comment (nested);
 * - string: `escapes` (backslash escapes), `prefix` ("", e, n, b, x or u&) and
 *   `prefixAt` (where the prefix word starts); `start` is the opening quote;
 * - identifier: a quoted identifier;
 * - dollar: a dollar-quoted body, `tag` its delimiter;
 * - meta: a psql meta-command, from an unquoted backslash to the next LF.
 * Code outside every span (blanks, `;`, numbers, operators) is not listed.
 *
 * `plainEscapes` is how a plain '' (or N'') string reads: false with
 * standard_conforming_strings on, true with it off. E'' always takes backslash
 * escapes; B'', X'' and U&'' never do. `diverge(index)` hears every quote after an
 * odd run of backslashes in a plain string read without escapes.
 * psql drops a UTF-8 byte order mark at the start of the input; `bom: false` reads
 * it as an identifier character instead (text that is not the start of a file).
 * `meta: false` reads a backslash as a code character instead of a meta-command
 * (a reading that only asks for statement heads; psql itself always reads meta).
 * `dotJunk: true` also reads a word right after a digit and a dot as number junk
 * (`1.e'x'` holds a plain string, as psql 15 and later read it); without it that word
 * is a prefix, the reading the migration check keeps (see the local-migrate runbook).
 *
 * Returns { spans, unterminated }: at an unterminated span the scan stops, and
 * `unterminated` is the UnterminatedSpan (null when every span ends).
 * @param {string} sql
 * @param {{ plainEscapes?: boolean, diverge?: (index: number) => void, bom?: boolean, meta?: boolean, dotJunk?: boolean }} [options]
 */
export function lexSql(sql, { plainEscapes = false, diverge, bom = true, meta = true, dotJunk = false } = {}) {
  const spans = [];
  const push = (span) => { spans.push(span); return span.end; };
  const string = (at, prefix, prefixAt) => {
    const plain = prefix === "" || prefix === "n";
    const escapes = prefix === "e" || (plainEscapes && plain);
    const end = quotedEnd(sql, at, "'", escapes, plain ? diverge : undefined);
    return push({ kind: "string", start: at, end, escapes, prefix, prefixAt });
  };
  try {
    for (let i = bom && sql[0] === "\ufeff" ? 1 : 0; i < sql.length;) {
      const ch = sql[i];
      if (ch === "-" && sql[i + 1] === "-") {
        let j = i;
        while (j < sql.length && sql[j] !== "\n" && sql[j] !== "\r") j += 1;
        i = push({ kind: "line-comment", start: i, end: j });
        continue;
      }
      if (ch === "/" && sql[i + 1] === "*") { i = push({ kind: "block-comment", start: i, end: blockCommentEnd(sql, i) }); continue; }
      if (ch === "\\" && meta) {
        const eol = sql.indexOf("\n", i);
        i = push({ kind: "meta", start: i, end: eol < 0 ? sql.length : eol });
        continue;
      }
      if (IDENT_START.test(ch)) {
        let j = i;
        while (j < sql.length && IDENT_PART.test(sql[j])) j += 1;
        const word = sql.slice(i, j).toLowerCase();
        push({ kind: "word", start: i, end: j, text: word });
        // After a digit the word is number junk (1e'x' is 1e, then a plain string), not a prefix.
        const junk = /[0-9]/.test(sql[i - 1] ?? "") || (dotJunk && numberBeforeDot(sql, i, spans));
        const prefix = junk ? "" : word;
        if (sql[j] === "'") i = string(j, ["e", "n", "b", "x"].includes(prefix) ? prefix : "", i);
        else if (prefix === "u" && sql[j] === "&" && sql[j + 1] === "'") i = string(j + 1, "u&", i);
        else i = j;
        continue;
      }
      if (ch === "'") { i = string(i, "", i); continue; }
      if (ch === '"') { i = push({ kind: "identifier", start: i, end: quotedEnd(sql, i, ch, false) }); continue; }
      const tag = ch === "$" ? dollarTag(sql, i) : "";
      if (tag) {
        const close = sql.indexOf(tag, i + tag.length);
        if (close === -1) throw new UnterminatedSpan("dollar", i, tag);
        i = push({ kind: "dollar", start: i, end: close + tag.length, tag });
        continue;
      }
      i += 1;
    }
  } catch (error) {
    if (!(error instanceof UnterminatedSpan)) throw error;
    return { spans, unterminated: error };
  }
  return { spans, unterminated: null };
}

/** Whether `sql` holds a number token `1.` or `1_2.` right before `at`: digits that start a token. */
function numberBeforeDot(sql, at, spans) {
  if (sql[at - 1] !== ".") return false;
  let start = -1;
  for (let k = at - 2; k >= 0 && /[0-9_]/.test(sql[k]); k -= 1) if (sql[k] !== "_") start = k;
  if (start < 0) return false;
  const before = sql[start - 1] ?? "";
  return spans.at(-2)?.end === start || !(IDENT_PART.test(before) || before === ".");
}

/** 1-based line of `index` in `sql`. */
export function lineAt(sql, index) {
  return sql.slice(0, index).split("\n").length;
}
