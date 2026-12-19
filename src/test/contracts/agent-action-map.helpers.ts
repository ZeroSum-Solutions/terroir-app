import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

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

/** Every POST, PUT, PATCH or DELETE under /api/pilot/, from the shared inventory extractor. */
export function discoverRouteWrites(root: string): Handler[] {
  const { operations } = discoverRouteOperations({ projectRoot: root }) as {
    operations: { method: string; path: string; source: { file: string } }[];
  };
  return operations
    .filter((op) => op.path.startsWith("/api/pilot/") && (WRITE_METHODS as readonly string[]).includes(op.method))
    .map((op) => ({ file: op.source.file, method: op.method }));
}

const isTestFile = (name: string) => /\.(test|spec)\./.test(name);
const USE_SERVER = /["'`]use server["'`]/;

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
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

/** Remove HTML comments (multi-line too) and fenced code blocks, so rows inside them do not count. */
export function stripHidden(markdown: string): string {
  const noComments = markdown.replace(/<!--[\s\S]*?-->/g, "");
  let fence: string | null = null;
  const kept: string[] = [];
  for (const line of noComments.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && mark) fence = mark[0];
    else if (fence !== null && mark && mark[0] === fence) fence = null;
    else if (fence === null) kept.push(line);
  }
  return kept.join("\n");
}

const strip = (cell: string) => cell.trim().replace(/^`+|`+$/g, "");
const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/** Reads only the first pipe table under "## Write actions" and the "assistant can propose: X of N" header. */
export function parseActionMap(markdown: string): { rows: Row[]; problems: string[]; claimed: { x: number; n: number } | null } {
  const text = stripHidden(markdown);
  const problems: string[] = [];
  const claims = [...text.matchAll(/assistant can propose:\s*(\d+)\s+of\s+(\d+)/gi)];
  if (claims.length !== 1) problems.push(`expected one "assistant can propose: X of N" header, found ${claims.length}`);
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^##\s+Write actions\s*$/.test(l));
  if (start < 0) return { rows: [], problems: [...problems, 'no "## Write actions" heading'], claimed: null };
  const rows: Row[] = [];
  let cols: Record<string, number> | null = null;
  let inTable = false;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim().startsWith("|")) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    const cells = cellsOf(line);
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) continue;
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

/** Agent write routes that reach the propose-only transport: the routes that create a proposal row. */
export function proposingRoutes(root: string): string[] {
  return discoverRouteWrites(root)
    .filter((h) => h.file.startsWith(AGENT_DIR) && readFileSync(path.join(root, h.file), "utf8").includes(PROPOSING_TRANSPORT))
    .map(keyOf)
    .sort();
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
    if (!kinds.some((kind) => r.note.includes(kind))) failures.push(`yes row names no proposal kind: ${keyOf(r)}`);
  }
  for (const kind of kinds) if (!yes.some((r) => r.note.includes(kind))) failures.push(`no yes row names the proposal kind ${kind}`);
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
