// Plain file rules of the forward SQL suites: the preflight that refuses a suite, or a file it
// includes, that the runner cannot follow; and the same for the files of a down -> up round trip.
// Pure text checks; no Docker, no database.
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import { REPO_ROOT } from "../local/candidate-target.mjs";
import { inlineIncludes } from "../local/verify-phase.mjs";
import { clientEncodingIn, transactionControlIn, utf8Text } from "./migrations.mjs";
import { BLANK, lexSql } from "./sql-lexer.mjs";

/**
 * The first lines of every forward suite. They keep any other way of sending the file safe: with
 * AUTOCOMMIT off psql opens a transaction and never commits it, and a session outside a transaction
 * block stops before the first write.
 */
export const FORWARD_SUITE_HEADER = [
  "\\set AUTOCOMMIT off",
  "set local terroir.forward_suite = 'on';",
  "do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;",
].join("\n");

// Scope: the preflight is a drift guard over committed, ordinarily written UTF-8 suite files, not
// an emulation of psql's scanner. A corner it reads differently from psql can hide transaction
// control or a psql meta-command. The runner's BEGIN, the marker it checks before ROLLBACK, and the
// ROLLBACK cover only the runner's own session (docs/runbooks/sql-suites.md, Scope and Limits).
const CONTROL_KEYWORDS = new Set(["begin", "commit", "end", "rollback", "abort", "savepoint", "release"]);
// Identifiers and dollar tags take any non-ASCII character, and a tag may have any length.
const IDENT = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
const DOLLAR_DELIM = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
const PARAM = /\$[0-9]+/y;
const NUMBER = /0[xXoObB][0-9A-Fa-f_]*|[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?/y;
// psql reads `1e-` as one token and `1_$a$` as one token; refuse both shapes rather than model them.
const EXPONENT_WITHOUT_DIGITS = /[eE][+-]/y;
// Every control byte except tab and line feed (a carriage return has its own rule).
const CONTROL_BYTE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
// Anything that would change how psql reads the rest of the file, or write from a second session.
const UNFOLLOWABLE = /standard_conforming_strings|client_encoding|\bset\s+(?:session\s+|local\s+)?names\b|\bdblink|\bpostgres_fdw\b|\bcopy\b[^;]*\bprogram\b/i;

// Unterminated span messages, as the preflight reports them.
const UNTERMINATED = { string: "quoted string", identifier: "quoted identifier", comment: "block comment" };
const SPAN_KIND = { string: "string", identifier: "identifier", comment: "block-comment", dollar: "dollar" };

/**
 * Splits ordinarily written psql input into statements at every `;` outside comments, strings,
 * quoted identifiers and dollar-quoted bodies, as the shared scanner (sql-lexer.mjs) finds them.
 * An identifier or number is one token; an unquoted backslash starts a meta-command to the end of
 * the line; variable interpolation is refused. The token rules below must open each span exactly
 * where the scanner does: a place where they part (a `--` comment that a carriage return ends) is
 * refused rather than read one way.
 * @returns {{ keyword: string, control: boolean, meta: boolean, text: string }[]}
 */
export function sqlStatements(text) {
  const numberAt = (from) => { for (const pattern of [PARAM, NUMBER]) { pattern.lastIndex = from; const m = pattern.exec(text); if (m) return m[0].length; } return 0; };
  const { spans, unterminated } = lexSql(text, { bom: false, numberAt });
  const quoted = spans.filter((span) => span.kind !== "word");
  const out = []; let words = [], start = -1, i = 0, next = 0;
  const at = (pattern) => { pattern.lastIndex = i; return pattern.exec(text)?.[0] ?? ""; };
  const flush = (end) => {
    if (words.length) {
      const [keyword, second] = words;
      const control = CONTROL_KEYWORDS.has(keyword) || ((keyword === "start" || keyword === "prepare") && second === "transaction");
      out.push({ keyword, control, meta: false, text: text.slice(start, end).trim() });
    }
    words = []; start = -1;
  };
  const lost = () => new Error(`a token psql may read differently from this check: ${text.slice(i, i + 40)}`);
  // The end of the span the scanner opened at `from`, which must be of `kind` (and escapes, for a string).
  const take = (from, kind, escapes) => {
    const span = quoted[next];
    if (!span && unterminated?.start === from && SPAN_KIND[unterminated.kind] === kind) {
      throw new Error(unterminated.kind === "dollar" ? `unterminated dollar-quoted body ${unterminated.tag.slice(0, 40)}` : `unterminated ${UNTERMINATED[unterminated.kind]}`);
    }
    if (span?.start !== from || span.kind !== kind || (escapes !== undefined && span.escapes !== escapes)) throw lost();
    next += 1;
    return span.end;
  };
  while (i < text.length) {
    const pending = quoted[next] ?? unterminated;
    if (pending && pending.start < i) throw lost();
    const c = text[i];
    if (c === "-" && text[i + 1] === "-") {
      i = take(i, "line-comment");
      if (text[i] === "\r") throw new Error(`a carriage return ends a -- comment: ${text.slice(Math.max(0, i - 40), i)}`);
      continue;
    }
    if (c === "/" && text[i + 1] === "*") { i = take(i, "block-comment"); continue; }
    if (c === ";") { flush(i + 1); i += 1; continue; }
    if (c === "\\") {
      flush(i);
      const eol = take(i, "meta");
      out.push({ keyword: "\\", control: false, meta: true, text: text.slice(i, eol).trim() });
      i = eol; continue;
    }
    if (start < 0 && !BLANK.test(c)) start = i; // psql's whitespace is ASCII only
    if (c === "'") { i = take(i, "string", false); continue; }
    if ((c === "e" || c === "E") && text[i + 1] === "'") { i = take(i + 1, "string", true); continue; }
    if (c === '"') { i = take(i, "identifier"); continue; }
    if (c === ":" && text[i + 1] === ":") { i += 2; continue; }
    if (c === ":" && /[A-Za-z_'"{\u0080-\uffff]/.test(text[i + 1] ?? "")) {
      throw new Error(`psql variable interpolation: ${text.slice(i, i + 40)}`);
    }
    if (c === "$" && at(DOLLAR_DELIM)) { i = take(i, "dollar"); continue; }
    if (pending?.start === i) throw lost();
    const number = at(PARAM) || at(NUMBER);
    if (number) {
      i += number.length;
      if (text[i] === "$") throw new Error(`a dollar sign right after a number: ${text.slice(i - number.length, i + 40)}`);
      if (at(EXPONENT_WITHOUT_DIGITS)) throw new Error(`malformed number (an exponent with no digits): ${text.slice(i - number.length, i + 40)}`);
      i += at(IDENT).length; continue;
    }
    const word = at(IDENT);
    if (word) { words.push(word.toLowerCase()); i += word.length; continue; }
    i += 1;
  }
  if (next < quoted.length || unterminated) throw lost();
  flush(text.length);
  return out;
}

/** A quote, then spaces and `--` comments holding a line break, then a quote: psql continues the string. */
function continuesString(text) {
  const gap = /(?:[ \t\n\f\v]|--[^\n]*)*/y;
  for (let i = text.indexOf("'"); i >= 0; i = text.indexOf("'", i + 1)) {
    gap.lastIndex = i + 1; const between = gap.exec(text)[0];
    if (between.includes("\n") && text[i + 1 + between.length] === "'") return true;
  }
  return false;
}

/** Why a file is not plain UTF-8 text whose lines end in a line feed, or null. */
function byteProblem(bytes) {
  const text = utf8Text(bytes);
  if (text === null) return "is not valid UTF-8";
  if (text.includes("\r")) return "contains a carriage return";
  const control = CONTROL_BYTE.exec(text);
  return control ? `contains a control byte (0x${control[0].charCodeAt(0).toString(16).padStart(2, "0")})` : null;
}

/** Why a suite or included file breaks a plain file rule, or null. Checked on its bytes. */
export function plainFileProblem(bytes) {
  return byteProblem(bytes) ?? (continuesString(utf8Text(bytes)) ? "contains a string continuation" : null);
}

/**
 * Why a file of a down -> up round trip could end the runner's transaction or hide its last lines, or null. Two readings must
 * both find nothing: the one of the migration runner (transactionControlIn, clientEncodingIn), which also takes a continued
 * string, and the one of the forward suites (sqlStatements). A COPY is refused: psql reads the lines after it as data.
 */
export function roundtripFileProblem(bytes) {
  const problem = byteProblem(bytes);
  if (problem) return problem;
  const text = utf8Text(bytes);
  try {
    const found = [...transactionControlIn(text), ...clientEncodingIn(text)];
    if (found.length) return `could end the transaction: ${found.slice(0, 3).join("; ")}`;
    const bad = sqlStatements(text).find((s) => s.control || s.meta || s.keyword === "copy");
    if (bad) return `could end the transaction: ${bad.text.slice(0, 80)}`;
  } catch (error) { return `cannot be checked: ${error.message}`; }
  const escape = UNFOLLOWABLE.exec(text);
  return escape ? `changes how psql reads the file or opens a second session: ${escape[0].slice(0, 40)}` : null;
}

/** Applies the plain file rules to a suite and every file it includes, as inlineIncludes follows them. */
function checkPlainFiles(path, root, refuse, file = path) {
  const full = resolve(root, file), bytes = readFileSync(full);
  const problem = plainFileProblem(bytes);
  if (problem) throw refuse(file === path ? problem : `includes ${file}, which ${problem}`);
  for (const line of bytes.toString("utf8").split("\n")) {
    const include = /^\\ir\s+(\S+)\s*$/.exec(line);
    if (include) checkPlainFiles(path, root, refuse, relative(root, resolve(dirname(full), include[1])).split(sep).join("/"));
  }
}

/** Refuses a forward suite that breaks a plain file rule (includes too), lacks the transaction probe,
 * or has transaction control or a psql meta-command of its own. Returns the inlined text. */
export function preflightForwardSuite(path, root = REPO_ROOT) {
  const refuse = (why) => new Error(`REFUSING: ${path} ${why}. The runner owns the transaction of every forward suite (docs/runbooks/sql-suites.md).`);
  const text = inlineIncludes(path, root); // containment and include depth first
  checkPlainFiles(path, root, refuse);
  if (continuesString(text)) throw refuse("contains a string continuation across an included file");
  const lines = text.split("\n"); let first = 0;
  while (first < lines.length && /^\s*(--.*)?$/.test(lines[first])) first += 1;
  const rest = lines.slice(first).join("\n");
  if (!rest.startsWith(`${FORWARD_SUITE_HEADER}\n`)) throw refuse("does not start with the transaction probe (FORWARD_SUITE_HEADER)");
  const escape = UNFOLLOWABLE.exec(rest);
  if (escape) throw refuse(`changes how psql reads the file or opens a second session: ${escape[0].slice(0, 40)}`);
  let statements;
  try { statements = sqlStatements(rest.slice(FORWARD_SUITE_HEADER.length)); }
  catch (error) { throw refuse(`cannot be checked: ${error.message}`); }
  const bad = statements.find((s) => s.control || s.meta);
  if (bad) throw refuse(`${bad.meta ? "has a psql meta-command" : "has its own transaction control"}: ${bad.text.slice(0, 80)}`);
  return text;
}
