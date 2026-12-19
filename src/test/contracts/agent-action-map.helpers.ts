import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

// The repo's own route inventory extractor (the one `verify:api-contract` gates).
// It reads `route.ts` files only; this helper adds no second extractor.
import { discoverRouteOperations } from "../../../scripts/generate-api-route-inventory.mjs";

export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
export const SERVER_ACTION = "server action";
export const AGENT_DIR = "src/app/api/pilot/agent/";
export const PROPOSING_TRANSPORT = "createProposalOnlyWriter";

export type Handler = Readonly<{ file: string; method: string }>;
export type Row = Readonly<{ action: string; file: string; method: string; proposal: string; note: string; line: number }>;

const posix = (p: string) => p.split(path.sep).join("/");

type RouteOp = { method: string; path: string; source: { file: string; localName?: string; exportKind?: string; moduleSpecifier?: string | null } };
const ROUTE_DIR = "src/app/api/pilot/";

/** Every pilot write operation the shared inventory extractor reports, with its export details. */
function routeWriteOps(root: string): RouteOp[] {
  const { operations } = discoverRouteOperations({ projectRoot: root }) as { operations: RouteOp[] };
  return operations.filter((op) => op.source.file.startsWith(ROUTE_DIR) && (WRITE_METHODS as readonly string[]).includes(op.method));
}

/** Every POST, PUT, PATCH or DELETE under src/app/api/pilot, including a route at /api/pilot itself and route groups. */
export const discoverRouteWrites = (root: string): Handler[] => routeWriteOps(root).map((op) => ({ file: op.source.file, method: op.method }));

const isTestFile = (name: string) => /\.(test|spec)\./.test(name);
const USE_SERVER = /["'`]use server["'`]/;

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`symbolic link under src/app/pilot is not supported: ${full}`);
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walk(full);
      return entry.isFile() && !isTestFile(entry.name) ? [full] : [];
    });
}

/** Fails closed on text: any file under src/app/pilot with the directive anywhere in it, in any extension. */
export function discoverServerActionFiles(root: string): Handler[] {
  return walk(path.join(root, "src/app/pilot"))
    .filter((file) => USE_SERVER.test(readFileSync(file, "utf8")))
    .map((file) => ({ file: posix(path.relative(root, file)), method: SERVER_ACTION }));
}

export const discoverHandlers = (root: string): Handler[] => [...discoverRouteWrites(root), ...discoverServerActionFiles(root)];

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** Remove HTML comments from one line. Returns the kept text; `state.open` stays true when the comment is still open at the end of the line. */
function dropComments(line: string, state: { open: boolean }): string {
  let out = "";
  let rest = line;
  for (;;) {
    if (state.open) {
      const end = rest.indexOf("-->");
      if (end < 0) return out;
      rest = rest.slice(end + 3);
      state.open = false;
      continue;
    }
    const start = rest.indexOf("<!--");
    if (start < 0) return out + rest;
    out += rest.slice(0, start);
    rest = rest.slice(start + 4);
    state.open = true;
  }
}

/**
 * The lines GitHub would render as markdown: outside fenced code (a closer must match the opener's
 * character and be at least as long) and outside HTML comments. A comment that never closes hides
 * the rest of the file, as it does on GitHub.
 */
export function visibleLines(markdown: string): string[] {
  const kept: string[] = [];
  let fence: { char: string; size: number } | null = null;
  const comment = { open: false };
  for (const raw of markdown.split("\n")) {
    if (fence) {
      const close = FENCE_CLOSE.exec(raw)?.[1];
      if (close && close[0] === fence.char && close.length >= fence.size) fence = null;
      continue;
    }
    // A line that starts or continues a comment block is raw HTML for the whole line.
    const block = comment.open || /^ {0,3}<!--/.test(raw);
    const line = dropComments(raw, comment);
    if (block) continue;
    const open = FENCE_OPEN.exec(line);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fence = { char: open[1][0], size: open[1].length };
      continue;
    }
    kept.push(line);
  }
  return kept;
}

const strip = (cell: string) => cell.trim().replace(/^`+|`+$/g, "");

/** Split a table row on unescaped pipes; a GFM-escaped pipe stays inside its cell. */
function cellsOf(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\" && line[i + 1] === "|") {
      cell += "|";
      i += 1;
    } else if (line[i] === "|") {
      cells.push(cell);
      cell = "";
    } else cell += line[i];
  }
  cells.push(cell);
  const trimmed = cells.map((c) => c.trim());
  if (trimmed[0] === "") trimmed.shift();
  if (trimmed[trimmed.length - 1] === "") trimmed.pop();
  return trimmed;
}

/** Reads only the first pipe table under "## Write actions" and the "assistant can propose: X of N" header. */
export function parseActionMap(markdown: string): { rows: Row[]; problems: string[]; claimed: { x: number; n: number } | null } {
  const lines = visibleLines(markdown);
  const problems: string[] = [];
  const claims = [...lines.join("\n").matchAll(/assistant can propose:\s*(\d+)\s+of\s+(\d+)/gi)];
  if (claims.length !== 1) problems.push(`expected one "assistant can propose: X of N" header, found ${claims.length}`);
  const start = lines.findIndex((l) => /^##\s+Write actions\s*$/.test(l));
  if (start < 0) return { rows: [], problems: [...problems, 'no "## Write actions" heading'], claimed: null };
  const rows: Row[] = [];
  let cols: Record<string, number> | null = null;
  let inTable = false;
  let delimiterSeen = false;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    // An indented (four spaces or a tab) line is an indented code block, never a table row.
    if (!/^ {0,3}\|/.test(line)) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    const cells = cellsOf(line);
    const isDelimiter = cells.every((c) => /^:?-{3,}:?$/.test(c));
    if (cols && !delimiterSeen) {
      if (!isDelimiter) problems.push("the header row is not followed by a delimiter row");
      delimiterSeen = true;
      if (isDelimiter) continue;
    }
    if (isDelimiter) continue;
    if (!cols) {
      const lower = cells.map((c) => c.toLowerCase());
      cols = { action: lower.indexOf("action"), file: lower.indexOf("handler file"), method: lower.indexOf("method"),
        proposal: lower.indexOf("assistant can propose"), note: lower.indexOf("note") };
      for (const [name, at] of Object.entries(cols)) if (at < 0) problems.push(`table header lacks the "${name}" column`);
      continue;
    }
    const get = (at: number) => (at >= 0 && at < cells.length ? strip(cells[at]) : "");
    rows.push({ action: get(cols.action), file: get(cols.file), method: get(cols.method), proposal: get(cols.proposal),
      note: cells[cols.note] ?? "", line: i + 1 });
  }
  if (!cols) problems.push("no table under the Write actions heading");
  const claimed = claims.length === 1 ? { x: Number(claims[0][1]), n: Number(claims[0][2]) } : null;
  return { rows, problems, claimed };
}

const keyOf = (h: { file: string; method: string }) => `${h.method.toLowerCase() === SERVER_ACTION ? SERVER_ACTION : h.method} ${h.file}`;

/** Handlers against rows: one row per handler, no row without a handler, every row says yes or no. */
export function compare(handlers: readonly Handler[], rows: readonly Row[]): string[] {
  const failures: string[] = [];
  const known = new Set(handlers.map(keyOf));
  const seen = new Set<string>();
  for (const r of rows) {
    const k = keyOf(r);
    if (seen.has(k)) failures.push(`duplicate row for ${k} (line ${r.line})`);
    seen.add(k);
    if (!known.has(k)) failures.push(`row names a handler that does not exist: ${k} (line ${r.line})`);
    if (!/^(yes|no)$/.test(r.proposal)) failures.push(`row lacks a yes/no value: ${k} (line ${r.line}, got "${r.proposal}")`);
  }
  for (const h of handlers) if (!seen.has(keyOf(h))) failures.push(`write handler has no row: ${keyOf(h)}`);
  return failures;
}

const MARKERS = ["createProposalOnlyWriter", "createProposalWriter", "pilot_agent_propose"];
const hasMarker = (text: string) => MARKERS.some((m) => text.includes(m));

/** Read the module an import names (relative or `@/`), or null when it is not a source file. */
function readImported(root: string, from: string, spec: string): { file: string; text: string } | null {
  const base = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : spec.startsWith(".") ? path.resolve(root, path.dirname(from), spec) : null;
  if (!base) return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base]) {
    try {
      return { file: path.relative(root, candidate), text: readFileSync(candidate, "utf8") };
    } catch {
      /* try the next form */
    }
  }
  return null;
}

const MAX_DEPTH = 4;

/**
 * The top-level names in a module that reach a proposal transport: a declaration that holds a marker, an
 * import whose own declaration in its source module reaches one (followed up to four modules deep), or
 * anything that mentions such a name, to a fixed point.
 */
function proposingNames(root: string, file: string, text: string, depth = 0): Set<string> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const decls: { names: string[]; refs: Set<string>; seed: boolean }[] = [];
  for (const st of source.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const target = depth < MAX_DEPTH ? readImported(root, file, st.moduleSpecifier.text) : null;
      const remote = target ? proposingNames(root, target.file, target.text, depth + 1) : new Set<string>();
      const clause = st.importClause;
      const whole = target !== null && hasMarker(target.text);
      if (clause?.name) decls.push({ names: [clause.name.text], refs: new Set(), seed: whole });
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) decls.push({ names: [bindings.name.text], refs: new Set(), seed: whole });
      if (bindings && ts.isNamedImports(bindings)) {
        for (const e of bindings.elements) decls.push({ names: [e.name.text], refs: new Set(), seed: remote.has((e.propertyName ?? e.name).text) });
      }
      continue;
    }
    const names: string[] = [];
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) names.push(d.name.getText(source));
    else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) names.push(st.name.text);
    const refs = new Set<string>();
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node)) refs.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(st);
    decls.push({ names, refs, seed: hasMarker(st.getText(source)) });
  }
  const bad = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of decls) {
      if (d.names.length === 0 || d.names.every((n) => bad.has(n))) continue;
      if (d.seed || [...d.refs].some((r) => bad.has(r) && !d.names.includes(r))) {
        for (const n of d.names) bad.add(n);
        changed = true;
      }
    }
  }
  return bad;
}

/**
 * Agent write handlers that create a proposal row, decided per method. A method counts when the declaration
 * it exports reaches a proposal transport. A re-exported method cannot be read here, so it fails closed.
 */
export function proposingRoutes(root: string): string[] {
  const found: string[] = [];
  for (const op of routeWriteOps(root)) {
    const file = op.source.file;
    if (!file.startsWith(AGENT_DIR)) continue;
    const text = readFileSync(path.join(root, file), "utf8");
    const names = proposingNames(root, file, text);
    const local = op.source.localName ?? op.method;
    const reexported = op.source.moduleSpecifier != null;
    if (reexported ? hasMarker(text) : names.has(local)) found.push(keyOf({ file, method: op.method }));
  }
  return found.sort();
}

/** True when `note` names `kind` as a whole token, so `receive.commit` is not found inside `receive.commit_prepared_cost`. */
export function namesKind(note: string, kind: string): boolean {
  const word = (c: string | undefined) => c !== undefined && /[\w.]/.test(c);
  for (let at = note.indexOf(kind); at >= 0; at = note.indexOf(kind, at + 1)) {
    if (!word(note[at - 1]) && !word(note[at + kind.length])) return true;
  }
  return false;
}

/** The yes column against code and the header against the rows. */
export function checkProposalColumn(
  root: string,
  rows: readonly Row[],
  claimed: { x: number; n: number } | null,
  kinds: readonly string[],
): string[] {
  const failures: string[] = [];
  const yes = rows.filter((r) => r.proposal === "yes");
  for (const r of yes) {
    if (r.method.toLowerCase() === SERVER_ACTION || !r.file.startsWith(AGENT_DIR)) failures.push(`yes row is not an agent route: ${keyOf(r)}`);
    if (!kinds.some((kind) => namesKind(r.note, kind))) failures.push(`yes row names no proposal kind: ${keyOf(r)}`);
  }
  for (const kind of kinds) if (!yes.some((r) => namesKind(r.note, kind))) failures.push(`no yes row names the proposal kind ${kind}`);
  const proposing = proposingRoutes(root);
  const claimedYes = yes.map(keyOf).sort();
  if (claimedYes.length !== proposing.length) failures.push(`${claimedYes.length} yes rows but ${proposing.length} routes create a proposal`);
  for (const k of proposing) if (!claimedYes.includes(k)) failures.push(`route creates a proposal but is not marked yes: ${k}`);
  for (const k of claimedYes) if (!proposing.includes(k)) failures.push(`marked yes but does not create a proposal: ${k}`);
  if (!claimed) failures.push("header count missing");
  else if (claimed.x !== yes.length || claimed.n !== rows.length) {
    failures.push(`header says ${claimed.x} of ${claimed.n}, rows give ${yes.length} of ${rows.length}`);
  }
  return failures;
}
