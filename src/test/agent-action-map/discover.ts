import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
const ROOT = process.cwd();

export type Handler = Readonly<{ file: string; method: string }>;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const rel = (full: string) => path.relative(ROOT, full).split(path.sep).join("/");

/** Names a module exports, from declarations and `export { a, b as c }` lists. */
export function exportedNames(source: string): string[] {
  const names = new Set<string>();
  for (const m of source.matchAll(/^\s*export\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of source.matchAll(/^\s*export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

export function discoverRouteHandlers(): Handler[] {
  const base = path.join(ROOT, "src/app/api/pilot");
  return walk(base)
    .filter((f) => path.basename(f) === "route.ts")
    .flatMap((f) => {
      const names = exportedNames(readFileSync(f, "utf8"));
      return WRITE_METHODS.filter((m) => names.includes(m)).map((method) => ({ file: rel(f), method }));
    });
}

const USE_SERVER = /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*\s*["']use server["']/;

/** Modules under src/app/pilot that start with "use server": one handler per exported name. */
export function discoverServerActions(): Handler[] {
  const base = path.join(ROOT, "src/app/pilot");
  return walk(base)
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .flatMap((f) => {
      const source = readFileSync(f, "utf8");
      if (!USE_SERVER.test(source)) return [];
      return exportedNames(source).map((name) => ({ file: rel(f), method: `action:${name}` }));
    });
}

export function discoverHandlers(): Handler[] {
  return [...discoverRouteHandlers(), ...discoverServerActions()];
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
    if (!text.trim().startsWith("|")) { cols = cols && text.trim() === "" ? cols : cols; return; }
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
