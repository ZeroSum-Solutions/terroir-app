import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
const ROOT = process.cwd();

export type Handler = Readonly<{ file: string; method: string }>;

function walk(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const rel = (full: string, root = ROOT) => path.relative(root, full).split(path.sep).join("/");

const hasMod = (node: ts.Node, kind: ts.SyntaxKind) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);

/** Names a module exports (TypeScript AST): declarations, export lists, re-exports and `default`. */
export function exportedNames(source: string, file = "module.tsx"): string[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const names = new Set<string>();
  for (const st of ast.statements) {
    if (ts.isExportAssignment(st)) { names.add("default"); continue; }
    if (ts.isExportDeclaration(st)) {
      if (st.isTypeOnly) continue;
      if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) if (!el.isTypeOnly) names.add(el.name.text);
      } else if (!st.exportClause) names.add("*");
      continue;
    }
    if (!hasMod(st, ts.SyntaxKind.ExportKeyword)) continue;
    if (hasMod(st, ts.SyntaxKind.DefaultKeyword)) { names.add("default"); continue; }
    if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) { if (st.name) names.add(st.name.text); }
    else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
    }
  }
  return [...names];
}

export function discoverRouteHandlers(root = ROOT): Handler[] {
  const base = path.join(root, "src/app/api/pilot");
  return walk(base)
    .filter((f) => path.basename(f) === "route.ts")
    .flatMap((f) => {
      const names = exportedNames(readFileSync(f, "utf8"), f);
      return WRITE_METHODS.filter((m) => names.includes(m)).map((method) => ({ file: rel(f, root), method }));
    });
}

const isUseServer = (st: ts.Statement) => ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression) && st.expression.text === "use server";

/** Names of functions (declared or assigned) that carry their own "use server" directive. */
function inlineActions(ast: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body && ts.isBlock(node.body) && node.body.statements.some(isUseServer)) {
      const parent = node.parent;
      const name = (ts.isFunctionDeclaration(node) && node.name?.text) || (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && parent.name.text) || "anonymous";
      out.push(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return out;
}

/** Modules under src/app/pilot with a module-level "use server" (one handler per export, default included) and functions with an inline "use server". */
export function discoverServerActions(root = ROOT): Handler[] {
  const base = path.join(root, "src/app/pilot");
  return walk(base)
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .flatMap((f) => {
      const source = readFileSync(f, "utf8");
      if (!source.includes("use server")) return [];
      const ast = ts.createSourceFile(f, source, ts.ScriptTarget.Latest, true, f.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
      const names = ast.statements.some(isUseServer) ? exportedNames(source, f) : [];
      const all = [...new Set([...names, ...inlineActions(ast)])];
      return all.map((name) => ({ file: rel(f, root), method: `action:${name}` }));
    });
}

export function discoverHandlers(root = ROOT): Handler[] {
  return [...discoverRouteHandlers(root), ...discoverServerActions(root)];
}

export type Row = Readonly<{ action: string; file: string; method: string; proposal: string; line: number }>;

const strip = (cell: string) => cell.trim().replace(/^`+|`+$/g, "");

export function parseActionMap(markdown: string): { rows: Row[]; problems: string[]; claimed: { x: number; n: number } | null } {
  const problems: string[] = [];
  const rows: Row[] = [];
  const lines = markdown.split("\n");
  const claim = /Assistant can propose:\s*(\d+)\s+of\s+(\d+)/.exec(markdown);
  let cols: Record<string, number> | null = null;
  lines.forEach((text, i) => {
    if (!text.trim().startsWith("|")) return;
    const cells = text.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) return;
    const lower = cells.map((c) => c.toLowerCase());
    if (lower.includes("handler file")) {
      cols = { action: lower.indexOf("action"), file: lower.indexOf("handler file"), method: lower.indexOf("method"), proposal: lower.indexOf("assistant can propose") };
      for (const [k, v] of Object.entries(cols)) if (v < 0) problems.push(`table header lacks the "${k}" column`);
      return;
    }
    if (!cols) return;
    const get = (idx: number) => (idx >= 0 && idx < cells.length ? strip(cells[idx]) : "");
    rows.push({ action: get(cols.action), file: get(cols.file), method: get(cols.method), proposal: get(cols.proposal), line: i + 1 });
  });
  if (!cols) problems.push("no action table found");
  return { rows, problems, claimed: claim ? { x: Number(claim[1]), n: Number(claim[2]) } : null };
}

export const key = (h: { file: string; method: string }) => `${h.method} ${h.file}`;

export function compare(handlers: readonly Handler[], rows: readonly Row[]): string[] {
  const failures: string[] = [];
  const known = new Set(handlers.map(key));
  const seen = new Map<string, Row>();
  for (const r of rows) {
    const k = key(r);
    if (seen.has(k)) failures.push(`duplicate row for ${k} (line ${r.line})`);
    seen.set(k, r);
    if (!known.has(k)) failures.push(`row names a handler that does not exist: ${k} (line ${r.line})`);
    if (!/^(yes|no)$/.test(r.proposal)) failures.push(`row lacks a yes/no "assistant can propose" value: ${k} (line ${r.line}, got "${r.proposal}")`);
  }
  for (const h of handlers) if (!seen.has(key(h))) failures.push(`write handler has no row: ${key(h)}`);
  return failures;
}
