// The ordered forward migration list and the one-transaction apply step.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { topLevelStatementHeads } from "./sql-statements.mjs";

const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
// A statement that opens, ends or splits a transaction (and PREPARE, which only
// PREPARE TRANSACTION needs here) would split a file from its history row, which
// share one `psql -1` transaction.
const TRANSACTION_HEADS = new Set(["abort", "begin", "commit", "end", "prepare", "release", "rollback", "savepoint", "start"]);
// psql's and the server's lexer classes (psqlscan.l, scan.l): every byte at or above
// 0x80 is an identifier character, and only these six are blanks. Indexing is by
// UTF-16 unit, and every unit of a non-ASCII character is at or above U+0080.
const IDENT_START = /[A-Za-z_\u0080-\uffff]/;
const IDENT_PART = /[A-Za-z_\u0080-\uffff0-9$]/;
const TAG_PART = /[A-Za-z_\u0080-\uffff0-9]/;
const BLANK = /[ \t\n\r\f\v]/;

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
  throw new Error(`unterminated ${quote === "'" ? "string" : "quoted identifier"}`);
}

function blockCommentEnd(sql, i) {
  let depth = 0;
  for (let j = i; j < sql.length;) {
    if (sql.startsWith("/*", j)) { depth += 1; j += 2; continue; }
    if (sql.startsWith("*/", j)) { depth -= 1; j += 2; if (depth === 0) return j; continue; }
    j += 1;
  }
  throw new Error("unterminated block comment");
}

/**
 * Index just past a dollar-quoted body that opens at `i`, or -1 when `$` opens none
 * ($1, a lone $). The scanner reaches a `$` only at a token start (an identifier,
 * x$y included, is consumed whole), so `1$$` opens a quote here as it does in psql.
 */
function dollarQuoteEnd(sql, i) {
  let j = i + 1;
  if (sql[j] !== "$") {
    if (!IDENT_START.test(sql[j] ?? "")) return -1;
    while (j < sql.length && TAG_PART.test(sql[j])) j += 1;
    if (sql[j] !== "$") return -1;
  }
  const tag = sql.slice(i, j + 1);
  const close = sql.indexOf(tag, j + 1);
  if (close === -1) throw new Error(`unterminated dollar quote ${tag}`);
  return close + tag.length;
}

/**
 * One reading of the file. `plainEscapes` is how a plain '' (or N'') string reads:
 * false with standard_conforming_strings on, true with it off. E'' always takes
 * backslash escapes; B'', X'' and U&'' never do. `spans`, when given, receives every
 * skipped span as [kind, start, end] (comment, string, identifier, dollar), in order.
 */
function scan(sql, plainEscapes, diverge, spans) {
  const found = [];
  const lineAt = (index) => sql.slice(0, index).split("\n").length;
  let head = null;
  let headAt = 0;
  const endStatement = () => {
    if (TRANSACTION_HEADS.has(head)) found.push(`line ${lineAt(headAt)}: ${head}`);
    head = null;
  };
  const skipped = (kind, start, end) => { spans?.push([kind, start, end]); return end; };
  const string = (at, prefix) => {
    const plain = prefix === "" || prefix === "n";
    const escapes = prefix === "e" || (plainEscapes && plain);
    return skipped("string", at, quotedEnd(sql, at, "'", escapes, plain && diverge ? (j) => diverge(lineAt(j)) : undefined));
  };
  // psql drops a UTF-8 byte order mark at the start of the input.
  for (let i = sql[0] === "\ufeff" ? 1 : 0; i < sql.length;) {
    const ch = sql[i];
    // A line comment ends at LF or CR, as in the PostgreSQL and psql lexers.
    if (ch === "-" && sql[i + 1] === "-") {
      let j = i;
      while (j < sql.length && sql[j] !== "\n" && sql[j] !== "\r") j += 1;
      i = skipped("comment", i, j);
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") { i = skipped("comment", i, blockCommentEnd(sql, i)); continue; }
    if (BLANK.test(ch)) { i += 1; continue; }
    if (ch === ";") { endStatement(); i += 1; continue; }
    if (ch === "\\") {
      found.push(`line ${lineAt(i)}: psql meta-command ${/^\\\S*/.exec(sql.slice(i))[0]}`);
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }
    if (head === null) { head = ""; headAt = i; }
    if (IDENT_START.test(ch)) {
      let j = i;
      while (j < sql.length && IDENT_PART.test(sql[j])) j += 1;
      const word = sql.slice(i, j).toLowerCase();
      if (headAt === i) head = word;
      // After a digit the word is number junk (1e'x' is 1e, then a plain string), not a prefix.
      const prefix = /[0-9]/.test(sql[i - 1] ?? "") ? "" : word;
      if (sql[j] === "'") i = string(j, ["e", "n", "b", "x"].includes(prefix) ? prefix : "");
      else if (prefix === "u" && sql[j] === "&" && sql[j + 1] === "'") i = string(j + 1, "u&");
      else i = j;
      continue;
    }
    if (ch === "'") { i = string(i, ""); continue; }
    if (ch === '"') { i = skipped("identifier", i, quotedEnd(sql, i, ch, false)); continue; }
    if (ch === "$") {
      const end = dollarQuoteEnd(sql, i);
      if (end !== -1) { i = skipped("dollar", i, end); continue; }
    }
    i += 1;
  }
  endStatement();
  return found;
}

const lineNumber = (entry) => Number(/^line (\d+)/.exec(entry)[1]);

/**
 * What in a SQL file would break the one transaction `psql -1` runs it in, as
 * "line N: <what>" entries (empty when none).
 *
 * Scope: this is a drift guard for migrations written plainly in UTF-8 (committed,
 * reviewed, immutable on main), not a byte-exact emulation of psql under every client
 * encoding. db:migrate pins the client encoding to UTF8, every file must be valid
 * UTF-8, and clientEncodingIn refuses a file that would undo the pin or depend on it.
 *
 * A small lexer that follows psql's token rules (for UTF-8 text) skips -- and nested block comments, '' strings, quoted identifiers
 * and dollar-quoted bodies, then reports (a) every top-level statement whose first
 * keyword is in TRANSACTION_HEADS and (b) every backslash outside those spans: psql
 * reads an unquoted backslash anywhere as a meta-command (\q, \i, \!), and no SQL
 * token holds one. PL/pgSQL BEGIN/END sits in a quoted body and is never reported. A
 * SQL-standard BEGIN ATOMIC body is reported (fails closed); no migration uses one.
 *
 * A plain '' string reads differently when standard_conforming_strings is off
 * (backslash escapes, as in E''). The verdict must not depend on that setting, which
 * a file, a role or a database can change: (c) a quote after an odd run of
 * backslashes in a plain string, the only place the two readings part, is reported,
 * with what the escape reading finds. (d) A NUL character is reported: psql reads a
 * line as a C string and drops the rest of it, which the lexer would read on. Throws
 * on an unterminated span (unless a NUL already refuses the file).
 * @param {string} sql
 * @returns {string[]}
 */
export function transactionControlIn(sql) {
  const nuls = [...sql.matchAll(/\0/g)].map((match) => `line ${sql.slice(0, match.index).split("\n").length}: a NUL character (psql drops the rest of its line)`);
  const diverging = [];
  let found = [];
  try {
    found = scan(sql, false, (line) => diverging.push(`line ${line}: a quote after a backslash in a '' string (read differently with standard_conforming_strings off)`));
  } catch (error) {
    if (!nuls.length) throw error;
  }
  // With no such quote the two readings are the same. With one, the file is refused
  // already; the escape reading adds what it would run (and may not end at all).
  let offReading = [];
  if (diverging.length) {
    try { offReading = scan(sql, true); } catch { /* refused by the diverging entry */ }
  }
  const all = [...new Set([...nuls, ...found, ...diverging, ...offReading])];
  return all.sort((left, right) => lineNumber(left) - lineNumber(right));
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * A file's bytes as text, or null when they are not valid UTF-8 (a lone or truncated
 * sequence, a Latin-1 or SJIS byte). A leading byte order mark is kept, as
 * readFileSync keeps it, so the text checked and recorded does not change.
 * @param {Uint8Array} bytes
 */
export function utf8Text(bytes) {
  try { return UTF8.decode(bytes); } catch { return null; }
}

/** `sql` with the spans of the given kinds blanked to spaces (line breaks and length kept). */
function blanked(sql, spans, kinds) {
  let out = "";
  let at = 0;
  for (const [kind, start, end] of spans) {
    if (!kinds.includes(kind)) continue;
    out += sql.slice(at, start) + sql.slice(start, end).replace(/[^\n\r]/g, " ");
    at = end;
  }
  return out + sql.slice(at);
}

/**
 * What in a file names the client encoding or would read differently under another
 * one, as "line N: <what>" entries (empty when none). The lexer is a drift guard for
 * plainly written UTF-8 files: it reads Unicode text, which is what psql reads only
 * while the session's client encoding is UTF8. db:migrate pins that encoding for its
 * session; this refuses what would undo the pin or depend on it:
 * (a) the plain spellings client_encoding and SET [LOCAL | SESSION] NAMES anywhere
 * outside a comment: in code, a string (set_config takes the name as a string), a
 * quoted identifier or a dollar-quoted body. SET NAMES also matches an UPDATE that
 * sets a column called names (a known false positive). A name spelled through escapes
 * (U&"...", an E'' string), a LIKE pattern or pieces joined at run time is not seen;
 * (b) a non-ASCII character directly followed by a backslash in code or in a ''
 * string, or by one of @ [ ] ^ ` { | } ~ in code. In SJIS, BIG5 or GBK such a byte can
 * end a two-byte character, so psql would not see it. This rule only narrows what a
 * missed encoding change can hide: it does not cover one, since other bytes (a CR in
 * SJIS, any byte in BIG5 or GBK) can be hidden too. What holds is the pin (each
 * session starts in UTF8) and the refusal of a file that is not valid UTF-8; neither
 * stops a file that changes the encoding part-way through itself.
 * Throws on an unterminated span (transactionControlIn refuses those first).
 * @param {string} sql
 * @returns {string[]}
 */
export function clientEncodingIn(sql) {
  const spans = [];
  scan(sql, false, undefined, spans);
  const found = [];
  const report = (text, pattern, what, offset = 0) => {
    for (const match of text.matchAll(pattern)) {
      const index = offset + match.index;
      found.push([index, `line ${sql.slice(0, index).split("\n").length}: ${what(match[0])}`]);
    }
  };
  const named = blanked(sql, spans, ["comment"]);
  report(named, /client_encoding/gi, () => "client_encoding (a client encoding change)");
  report(named, /\bset\s+(?:(?:local|session)\s+)?names\b/gi, () => "SET NAMES (a client encoding change)");
  const code = blanked(sql, spans, ["comment", "string", "identifier", "dollar"]);
  report(code, /[\u0080-\uffff][\\@[\]^`{|}~]/g, (pair) => `a non-ASCII character before ${pair.at(-1)} in code`);
  for (const [kind, start, end] of spans) {
    if (kind === "string") report(sql.slice(start, end), /[\u0080-\uffff]\\/g, () => "a non-ASCII character before a backslash in a string", start);
  }
  return found.sort((left, right) => left[0] - right[0]).map(([, entry]) => entry);
}

/**
 * Validates every file name, symlink and transaction statement and reads the SQL
 * once, so nothing can fail after a teardown and the text applied is the text
 * checked.
 * @returns {{ version: string, name: string, file: string, sql: string }[]}
 */
export function forwardMigrations(directory) {
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(".sql"))
    .sort((left, right) => (left.name < right.name ? -1 : 1));
  const migrations = [];
  for (const entry of entries) {
    const { name } = entry;
    if (!entry.isFile()) throw new Error(`REFUSING: migration ${name} is not a regular file (a symlink or directory).`);
    const match = name.match(FILE);
    if (!match) throw new Error(`REFUSING: unexpected migration file name ${name}.`);
    const file = resolve(directory, name);
    const sql = utf8Text(readFileSync(file));
    if (sql === null) throw new Error(`REFUSING: migration ${name} is not valid UTF-8; every migration file is read and checked as UTF-8.`);
    const control = scannedTransactionControl(sql, name);
    if (control.length) {
      throw new Error(`REFUSING: migration ${name} has a top-level transaction statement or psql meta-command (${control.join("; ")}); it runs inside one psql -1 transaction with its history row.`);
    }
    const encoding = clientEncodingIn(sql);
    if (encoding.length) {
      throw new Error(`REFUSING: migration ${name} names or relies on the client encoding (${encoding.join("; ")}); db:migrate runs every file with the client encoding pinned to UTF8.`);
    }
    const migration = { version: match[1], name: match[2], file, sql };
    // Checked here, before any lock or teardown, so a collision never costs a database.
    historyTag(migration);
    // The history row follows the file on the same stdin stream; COPY FROM STDIN would read it as data.
    // The Supabase CLI runs a file outside an explicit transaction block, where Postgres
    // refuses a top-level LOCK; inside a DO block or function body it is accepted.
    // A per-statement directive would end a DO-block lock with its statement and leave a partial file on failure.
    if (/transaction\s*=\s*false/i.test(sql)) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} opts out of one transaction per file.`);
    if (statementHeads(migration).includes("lock")) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} has a top-level LOCK statement; put it in a DO block so the Supabase CLI can apply the file (safe only while the runner applies the file as one transaction).`);
    if (/\bcopy\b[\s\S]*?\bfrom\s+stdin\b/i.test(withoutComments(sql))) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} uses COPY ... FROM STDIN, which would swallow its history row.`);
    migrations.push(migration);
  }
  const versions = migrations.map((migration) => migration.version);
  if (new Set(versions).size !== versions.length) throw new Error("REFUSING: duplicate migration versions.");
  if (migrations.length === 0) throw new Error("REFUSING: no migrations found.");
  return migrations;
}

/** transactionControlIn, with an unterminated span reported as a refusal that names the file. */
function scannedTransactionControl(sql, file) {
  try {
    return transactionControlIn(sql);
  } catch (error) {
    throw new Error(`REFUSING: migration ${file} could not be scanned: ${error.message}.`);
  }
}

/** SQL with comments blanked, so a comment can neither hide COPY ... FROM STDIN nor trip the check. */
export function withoutComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

function statementHeads(migration) {
  try {
    return topLevelStatementHeads(migration.sql);
  } catch (error) {
    throw new Error(`REFUSING: migration ${migration.version}_${migration.name} could not be scanned: ${error.message}.`);
  }
}

export const HISTORY_TABLE_SQL = `create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text not null primary key,
  statements text[],
  name text
);`;

// Default privileges a hand-applied migration run must not inherit: new public
// objects would otherwise grant CRUD/EXECUTE to anon and authenticated.
export const DEFAULT_PRIVILEGE_REVOKES = `alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;`;

export const DEFAULT_ACL_QUERY = `select coalesce(string_agg(defaclobjtype::text || ':' || array_to_string(defaclacl, ','), ' | ' order by defaclobjtype::text), 'none')
from pg_default_acl where defaclrole = 'postgres'::regrole and defaclnamespace = 'public'::regnamespace`;

const TAG_PREFIX = "terroir_migration_";

/**
 * Dollar-quote tag for a file's text in its history row. A file that contains the
 * tag prefix anywhere is refused: that also covers text ending in a partial tag,
 * which the appended closing tag would otherwise complete.
 */
export function historyTag(migration) {
  const tag = `$${TAG_PREFIX}${migration.version}$`;
  if (migration.sql.includes(TAG_PREFIX)) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} contains the history quote tag prefix ${TAG_PREFIX}.`);
  return tag;
}

/**
 * The history row for one file. `statements` holds the exact text applied, as
 * one element: the CLI splits with its own parser, and a hand-written splitter
 * would cut dollar-quoted bodies. assertHistoryMatches compares its md5.
 */
export function historyInsert(migration) {
  const tag = historyTag(migration);
  return `insert into supabase_migrations.schema_migrations (version, name, statements) values ('${migration.version}', '${migration.name}', array[${tag}${migration.sql}${tag}]);`;
}

/**
 * psql arguments and stdin that apply one file and record its history row in a
 * single transaction (-1): both commit or neither does. The row follows the file
 * on stdin (an argument is capped at 128 KiB); the leading newline closes a
 * trailing line comment.
 */
export function applyArgs(migration) {
  return { args: ["-1", "-f", "-"], input: `${migration.sql}\n;\n${historyInsert(migration)}\n` };
}

/** @param {(args: string[], input: string) => string} psql */
export function applyAll(migrations, psql, log = console.log) {
  const started = Date.now();
  for (const [index, migration] of migrations.entries()) {
    try {
      const { args, input } = applyArgs(migration);
      psql(args, input);
    } catch (error) {
      throw new Error(`migration ${migration.version}_${migration.name} failed (rolled back, unless the connection dropped after commit: check schema_migrations): ${error.message}`);
    }
    if ((index + 1) % 25 === 0 || index + 1 === migrations.length) {
      log(`applied ${index + 1}/${migrations.length} (through ${migration.version})`);
    }
  }
  return Date.now() - started;
}
