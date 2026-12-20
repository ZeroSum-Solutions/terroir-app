// A static scan of a script module's synchronous children, for
// script-children-bounded.test.ts. That test proves each bounded helper starts
// its child under the child guard; this scan proves nothing else in the module
// starts one: every call site sits inside a helper the test names, and its
// options carry killSignal "SIGKILL" and a timeout that resolves to a positive
// whole number at or below the guard's ceiling. A raw call added to main() (or
// at the top level) is reported, so a later edit cannot bypass the helpers while
// every runtime test stays green.
//
// It fails closed on the forms it does not parse: the child module must be
// reached by exactly one plain named import of the synchronous names (no alias,
// no namespace, require, dynamic import or builtin-module lookup), and every other
// use of an imported name must be a direct call.
//
// Built in parts so that this file never contains the names the src import scan
// (contracts/bounded-child.test.ts) searches for.
const childModule = ["child", "process"].join("_");
const builtinLookup = ["get", "Builtin", "Module"].join("");
export const SYNC_CHILD_NAMES = ["spawnSync", "execFileSync", "execSync"] as const;

const identifier = /^[A-Za-z_$][\w$]*$/u;

/** Text of the same length with every comment, string, template text and regex body blanked. */
export function maskNonCode(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k += 1) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  let braces = 0;
  let last = ""; // the last significant code character, to tell a regex from a division
  const templates: number[] = []; // brace depth at which each open `${` closes
  const template = () => { // i is just past a backtick or the `}` that closes `${...}`
    const start = i;
    while (i < text.length && text[i] !== "`" && !(text[i] === "$" && text[i + 1] === "{")) i += text[i] === "\\" ? 2 : 1;
    blank(start, Math.min(i, text.length));
    if (text[i] === "$") { templates.push(braces); i += 2; last = "{"; } else { i += 1; last = "`"; }
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const stop = text.indexOf("\n", i);
      const end = stop < 0 ? text.length : stop;
      blank(i, end);
      i = end;
    } else if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : close + 2;
      blank(i, end);
      i = end;
    } else if (ch === "/" && (last === "" || "(,=:[!&|?{};+-*%<>~^".includes(last))) {
      const start = i;
      let inClass = false;
      i += 1;
      while (i < text.length && text[i] !== "\n" && (inClass || text[i] !== "/")) {
        if (text[i] === "[") inClass = true;
        if (text[i] === "]") inClass = false;
        i += text[i] === "\\" ? 2 : 1;
      }
      blank(start + 1, i);
      i += 1;
      last = "/";
    } else if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < text.length && text[i] !== ch && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      blank(start + 1, i);
      i += 1;
      last = ch;
    } else if (ch === "`") {
      i += 1;
      template();
    } else if (ch === "}" && templates.length && templates[templates.length - 1] === braces) {
      templates.pop();
      i += 1;
      template();
    } else {
      if (ch === "{") braces += 1;
      if (ch === "}") braces -= 1;
      if (!/\s/u.test(ch)) last = /[\w$]/u.test(ch) ? "a" : ch;
      i += 1;
    }
  }
  return out.join("");
}

/** Index of the bracket that closes the one at `open`, in masked text; -1 when unbalanced. */
function closing(masked: string, open: number): number {
  const pair: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const want = pair[masked[open]];
  let depth = 0;
  for (let k = open; k < masked.length; k += 1) {
    if (masked[k] === masked[open]) depth += 1;
    else if (masked[k] === want && (depth -= 1) === 0) return k;
  }
  return -1;
}

type FunctionSpan = { name: string; params: [number, number]; body: [number, number] };

/** Every named function declaration with its parameter list and body spans. */
function functionSpans(masked: string): FunctionSpan[] {
  const spans: FunctionSpan[] = [];
  for (const match of masked.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/gu)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = closing(masked, open);
    const bodyOpen = close < 0 ? -1 : masked.indexOf("{", close);
    const bodyClose = bodyOpen < 0 ? -1 : closing(masked, bodyOpen);
    if (bodyClose < 0) throw new Error(`unbalanced function ${match[1]}: the scan cannot read this module`);
    spans.push({ name: match[1], params: [open, close], body: [bodyOpen, bodyClose] });
  }
  return spans;
}

/** Evaluates a bound written as numbers joined by `*` (underscores allowed); null otherwise. */
function numeric(expression: string): number | null {
  const parts = expression.trim().split("*").map(part => part.trim().replaceAll("_", ""));
  if (!parts.every(part => /^\d+$/u.test(part))) return null;
  return parts.reduce((product, part) => product * Number(part), 1);
}

export type SyncCall = { name: string; line: number; helper: string | null };
export type ScanResult = { calls: SyncCall[]; problems: string[] };

/**
 * Scans one script module. `helpers` names the functions allowed to start a
 * synchronous child; `known` resolves bounds the module imports from another.
 */
export function scanScriptChildren(
  text: string,
  helpers: readonly string[],
  ceiling: number,
  known: Record<string, number> = {},
): ScanResult {
  const masked = maskNonCode(text);
  const problems: string[] = [];
  const lineOf = (index: number) => text.slice(0, index).split("\n").length;

  if (text.includes(builtinLookup)) problems.push(`a builtin-module lookup (${builtinLookup})`);
  const mentions = text.split(childModule).length - 1;
  const imports = [...masked.matchAll(/^[ \t]*import\s*\{([^{}]*)\}\s*from\s*(["'])\s*\2\s*;?/gmu)]
    .filter(match => text.slice(match.index ?? 0, (match.index ?? 0) + match[0].length).includes(childModule));
  if (mentions !== 1 || imports.length !== 1) {
    problems.push(`the child module must be reached by exactly one plain named import (${mentions} mentions)`);
  }
  const names = (imports[0]?.[1] ?? "").split(",").map(part => part.trim()).filter(Boolean);
  for (const name of names) {
    if (!(SYNC_CHILD_NAMES as readonly string[]).includes(name)) problems.push(`imports "${name}": only the plain synchronous names are parsed`);
  }

  const spans = functionSpans(masked);
  const constants = new Map<string, number>();
  for (const match of masked.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*([\d_\s*]+);/gu)) {
    const value = numeric(match[2]);
    if (value !== null) constants.set(match[1], value);
  }
  const resolve = (expression: string, span: FunctionSpan | undefined): number | null => {
    const direct = numeric(expression);
    if (direct !== null || !identifier.test(expression)) return direct;
    if (span) { // a parameter: its default is the bound (the runtime test covers an explicit one)
      const params = masked.slice(span.params[0], span.params[1]);
      const fallback = new RegExp(`(?:^|[(,])\\s*${expression}\\s*=\\s*([A-Za-z_$][\\w$]*|[\\d_\\s*]+)\\s*(?:,|$)`, "u").exec(params);
      if (fallback) return resolve(fallback[1].trim(), undefined);
    }
    return constants.get(expression) ?? known[expression] ?? null;
  };

  const calls: SyncCall[] = [];
  const syncNames = names.filter(name => (SYNC_CHILD_NAMES as readonly string[]).includes(name));
  for (const name of syncNames) {
    for (const match of masked.matchAll(new RegExp(`(?<![\\w$.])${name.replace("$", "\\$")}(?![\\w$])`, "gu"))) {
      const at = match.index ?? 0;
      if (imports[0] && at >= (imports[0].index ?? 0) && at < (imports[0].index ?? 0) + imports[0][0].length) continue;
      const line = lineOf(at);
      const open = masked.slice(at + name.length).search(/\S/u) + at + name.length;
      if (masked[open] !== "(") {
        problems.push(`line ${line}: ${name} is used other than as a direct call`);
        continue;
      }
      const span = spans.filter(s => s.body[0] < at && at < s.body[1]).sort((a, b) => b.body[0] - a.body[0])[0];
      const helper = span?.name ?? null;
      calls.push({ name, line, helper });
      const where = `line ${line}: ${name} in ${helper ?? "the top level"}`;
      if (!helper || !helpers.includes(helper)) {
        problems.push(`${where} is outside the bounded helpers (${helpers.join(", ")})`);
        continue;
      }
      problems.push(...optionProblems(text, masked, open, span, where, resolve, ceiling));
    }
  }
  return { calls, problems };
}

/** The call's options: an object literal argument, or a const object the helper builds. */
function optionProblems(
  text: string,
  masked: string,
  open: number,
  span: FunctionSpan,
  where: string,
  resolve: (expression: string, span: FunctionSpan | undefined) => number | null,
  ceiling: number,
): string[] {
  const close = closing(masked, open);
  let argStart = open + 1;
  let depth = 0;
  for (let k = open + 1; k < close; k += 1) { // the last top-level argument holds the options
    if ("([{".includes(masked[k])) depth += 1;
    else if (")]}".includes(masked[k])) depth -= 1;
    else if (masked[k] === "," && depth === 0 && masked.slice(k + 1, close).trim()) argStart = k + 1;
  }
  const argument = masked.slice(argStart, close).trim().replace(/,$/u, "").trim();
  let start = argument.startsWith("{") ? masked.indexOf("{", argStart) : -1;
  if (start < 0 && identifier.test(argument)) {
    const declared = new RegExp(`\\bconst\\s+${argument}\\s*=\\s*\\{`, "u").exec(masked.slice(span.body[0], open));
    if (declared) start = span.body[0] + (declared.index ?? 0) + declared[0].length - 1;
  }
  if (start < 0) return [`${where} passes no options object the scan can read`];
  const end = closing(masked, start);
  const options = text.slice(start, end + 1);
  const problems: string[] = [];
  if (!/\bkillSignal\s*:\s*["']SIGKILL["']/u.test(options)) problems.push(`${where} has no killSignal "SIGKILL"`);
  const timeout = /\btimeout\s*(?::\s*([^,}\n]+?)\s*(?:,|\}|\n)|(?=[,}\n]))/u.exec(masked.slice(start, end + 1));
  const value = timeout ? resolve((timeout[1] ?? "timeout").trim(), span) : null;
  if (!timeout) problems.push(`${where} has no timeout`);
  else if (value === null || !Number.isInteger(value) || value <= 0 || value > ceiling) {
    problems.push(`${where} has a timeout (${(timeout[1] ?? "timeout").trim()}) that does not resolve to 1..${ceiling} ms`);
  }
  return problems;
}
