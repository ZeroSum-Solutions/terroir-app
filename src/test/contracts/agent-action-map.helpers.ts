import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// The repo's own route inventory extractor (the one `verify:api-contract` gates). Coverage does not use it:
// it checks the method column of rowed route files and the file-exact exclusions, which it reads when they are `route.ts` under src/app/api.
import { discoverRouteOperations } from "../../../scripts/generate-api-route-inventory.mjs";

import { ALL_PROPOSAL_KINDS, PROPOSAL_KINDS } from "@/domains/agents/proposal";

import type { ActionRow, OutsideEntry, TransportUser } from "./agent-action-map.data";

export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
export const SERVER_ACTION = "server action";
export const ROUTE_FILE_NAMES = ["route.ts", "route.tsx", "route.js", "route.jsx", "route.mjs"] as const;
/** Folders a router could read outside src/app. Each one fails the test, so no write can sit there unseen. */
export const UNSUPPORTED_ROUTER_ROOTS = ["app", "pages", "src/pages"] as const;
/** Next config files at the root. One whose text contains the word `pageExtensions` fails the test; a key built at run time is not seen. */
export const NEXT_CONFIG_FILES = ["next.config.ts", "next.config.mjs", "next.config.js", "next.config.cjs", "next.config.mts"] as const;

/** Proposal transport markers: the two writer factories, the function migration 0170 defines to create a proposal, and the propose-only client's path and fetch. */
export const TRANSPORT_MARKERS = [
  "createProposalOnlyWriter", "createProposalWriter", "pilot_agent_propose", "PROPOSE_RPC_PATH", "proposalOnlyFetch",
] as const;

/** An exclusion ending in "/" is a folder and covers every file under it; any other exclusion names one file and covers only that file. */
const covers = (prefix: string, file: string) => (prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix);

export type WriteFile = Readonly<{ file: string; route: boolean; serverAction: boolean }>;
type RowKey = Pick<ActionRow, "handler" | "method">;

const posix = (p: string) => p.split(path.sep).join("/");
const keyOf = (r: RowKey) => `${r.method} ${r.handler}`;
const isTestFile = (name: string) => /\.(test|spec)\./.test(name);
const USE_SERVER = /["'`]use server["'`]/;
const WRITE_WORD = new RegExp(`\\b(${WRITE_METHODS.join("|")})\\b`);
const RE_EXPORT = /\bexport\s*\*|\bexport\s*(type\s*)?\{[^}]*\}\s*from\b/;
const NAME_ESCAPE = /\\u[0-9a-fA-F{]/;
const COMMON_JS = /\bmodule\s*\.\s*exports\b|\bexports\s*[.[]|\brequire\s*\(/;

/** Every file under src/, relative and sorted. Nothing is skipped by folder, node_modules included, except a
 * __tests__ folder; test files are skipped by name. A symbolic link throws. */
export function srcFiles(root: string): string[] {
  const visit = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) throw new Error(`symbolic link under src is not supported: ${posix(path.relative(root, full))}`);
        if (entry.isDirectory()) return entry.name === "__tests__" ? [] : visit(full);
        return entry.isFile() && !isTestFile(entry.name) ? [posix(path.relative(root, full))] : [];
      });
  const src = path.join(root, "src");
  return existsSync(src) ? visit(src) : [];
}

export const isRouteFile = (file: string) => file.startsWith("src/app/") && (ROUTE_FILE_NAMES as readonly string[]).includes(path.posix.basename(file));
/** Text markers for ordinarily written source: a write method as an upper-case word anywhere (comments included),
 * `export` then white space and `*` or `{ ... } from`, a `\u` escape, or a CommonJS export or require. */
export const isWriteRouteText = (text: string) =>
  WRITE_WORD.test(text) || RE_EXPORT.test(text) || NAME_ESCAPE.test(text) || COMMON_JS.test(text);
export const isServerActionText = (text: string) => USE_SERVER.test(text);

/** Every write route file under src/app and every server action file under src/, by file. */
export function discoverWriteFiles(root: string): WriteFile[] {
  return srcFiles(root).flatMap((file) => {
    const text = readFileSync(path.join(root, file), "utf8");
    const route = isRouteFile(file) && isWriteRouteText(text);
    const serverAction = isServerActionText(text);
    return route || serverAction ? [{ file, route, serverAction }] : [];
  });
}

export const unsupportedRouterRoots = (root: string): string[] => [
  ...UNSUPPORTED_ROUTER_ROOTS.filter((dir) => existsSync(path.join(root, dir))).map((dir) => `unsupported router root: ${dir}`),
  ...NEXT_CONFIG_FILES.filter((file) => existsSync(path.join(root, file)) && readFileSync(path.join(root, file), "utf8").includes("pageExtensions"))
    .map((file) => `unsupported pageExtensions setting: ${file}`),
];

/** Each write file is a row or under one exclusion, never both; each row and each exclusion matches a write file.
 * Whether a route file's method rows are the right ones is routeMethodFailures' question, which reads the inventory. */
export function coverageFailures(files: readonly WriteFile[], rows: readonly RowKey[], outside: readonly OutsideEntry[]): string[] {
  const failures: string[] = [];
  const byFile = new Map(files.map((f) => [f.file, f]));
  const rowed = new Set<string>();
  const keys = new Set<string>();
  for (const r of rows) {
    if (keys.has(keyOf(r))) failures.push(`duplicate row for ${keyOf(r)}`);
    keys.add(keyOf(r));
    rowed.add(r.handler);
    const f = byFile.get(r.handler);
    if (!(r.method === SERVER_ACTION ? f?.serverAction : f?.route)) failures.push(`row file is not a write file: ${keyOf(r)}`);
  }
  const prefixes = new Set<string>();
  for (const o of outside) {
    if (!o.prefix.startsWith("src/")) failures.push(`exclusion must name a file or a folder under src/: ${o.prefix}`);
    if (prefixes.has(o.prefix)) failures.push(`exclusion listed twice: ${o.prefix}`);
    prefixes.add(o.prefix);
    if (o.reason.trim() === "") failures.push(`exclusion has no reason: ${o.prefix}`);
    if (!files.some((f) => covers(o.prefix, f.file))) failures.push(`stale exclusion: ${o.prefix}`);
  }
  for (const f of files) {
    const under = [...prefixes].filter((p) => covers(p, f.file)).length;
    if (under > 1) failures.push(`write file under more than one exclusion: ${f.file}`);
    if (under > 0 && rowed.has(f.file)) failures.push(`write file both rowed and excluded: ${f.file}`);
    if (under === 0 && !rowed.has(f.file)) failures.push(`unclassified write file: ${f.file}`);
    if (under > 0 || !rowed.has(f.file)) continue;
    // The write methods a route file needs rows for are the inventory's, so routeMethodFailures checks them.
    if (f.serverAction && !rows.some((r) => r.handler === f.file && r.method === SERVER_ACTION)) failures.push(`server action file has no server action row: ${f.file}`);
  }
  return failures;
}

type RouteOp = { method: string; source: { file: string } };

/** For each route file a method row names, and each write route file any row names (a `server action` row included),
 * the rows' methods equal the write methods the shared route inventory reports for it; a route file for which the
 * inventory reports none needs no method row. A file-exact exclusion may not name a route file the inventory reports a
 * write method for. An unrowed, unexcluded write route file is left to coverageFailures. */
export function routeMethodFailures(root: string, rows: readonly RowKey[], outside: readonly Pick<OutsideEntry, "prefix">[]): string[] {
  const routeRows = rows.filter((r) => r.method !== SERVER_ACTION);
  const rowedFiles = new Set(rows.map((r) => r.handler));
  const writeRouteFiles = discoverWriteFiles(root).filter((f) => f.route && rowedFiles.has(f.file)).map((f) => f.file);
  const checked = [...new Set([...routeRows.map((r) => r.handler), ...writeRouteFiles])];
  const named = outside.map((o) => o.prefix).filter((p) => !p.endsWith("/") && discoverWriteFiles(root).some((f) => f.route && f.file === p));
  if (checked.length === 0 && named.length === 0) return [];
  const failures: string[] = [];
  const readable = (file: string) => file.startsWith("src/app/api/") && path.posix.basename(file) === "route.ts";
  const { operations } = existsSync(path.join(root, "src/app/api"))
    ? (discoverRouteOperations({ projectRoot: root, sourceRoot: "src/app/api" }) as { operations: RouteOp[] })
    : { operations: [] };
  const reported = (file: string) => new Set(operations.filter((op) => op.source.file === file && (WRITE_METHODS as readonly string[]).includes(op.method)).map((op) => op.method));
  for (const file of named) {
    if (readable(file) && reported(file).size > 0) failures.push(`exclusion names a route file with a write method: ${[...reported(file)].join(", ")} ${file}`);
  }
  for (const file of checked) {
    if (!readable(file)) {
      failures.push(`route inventory does not read the rowed file: ${file}`);
      continue;
    }
    const exported = reported(file);
    const rowed = new Set(routeRows.filter((r) => r.handler === file).map((r) => r.method as string));
    for (const m of exported) if (!rowed.has(m)) failures.push(`write method has no row: ${m} ${file}`);
    for (const m of rowed) if (!exported.has(m)) failures.push(`row method is not exported: ${m} ${file}`);
  }
  return failures;
}

/** Non-test files under src/ whose text holds a proposal transport marker, from the same walk. */
export function discoverTransportFiles(root: string): string[] {
  return srcFiles(root).filter((file) => {
    const text = readFileSync(path.join(root, file), "utf8");
    return TRANSPORT_MARKERS.some((m) => text.includes(m));
  });
}

/**
 * The yes column: kinds present exactly on yes rows, each once per row, and every kind in `allKinds` named by a yes row,
 * compared as typed values. A named kind must be one the proposal domain accepts (`ALL_PROPOSAL_KINDS`, read from the
 * domain, or `allKinds`). Pass `ALL_PROPOSAL_KINDS` to require the map to show exactly the kinds the domain accepts.
 */
export function checkKinds(rows: readonly ActionRow[], allKinds: readonly string[] = PROPOSAL_KINDS): string[] {
  const failures: string[] = [];
  const accepted = new Set<string>([...ALL_PROPOSAL_KINDS, ...allKinds]);
  for (const r of rows) {
    const k = keyOf(r);
    if (r.assistantCanPropose && r.kinds.length === 0) failures.push(`yes row has no kinds: ${k}`);
    if (!r.assistantCanPropose && r.kinds.length > 0) failures.push(`no row has kinds: ${k}`);
    for (const kind of r.kinds) if (!accepted.has(kind)) failures.push(`unknown kind ${String(kind)}: ${k}`);
    for (const kind of new Set(r.kinds)) if (r.kinds.filter((x) => x === kind).length > 1) failures.push(`kind named twice on one row: ${kind}: ${k}`);
  }
  for (const kind of allKinds) {
    if (!rows.some((r) => r.assistantCanPropose && (r.kinds as readonly string[]).includes(kind))) failures.push(`no yes row has the proposal kind ${kind}`);
  }
  return failures;
}

/** The allowlist against the tree, both directions, each file once. */
export function compareTransportUsers(found: readonly string[], listed: readonly Pick<TransportUser, "file" | "reason">[]): string[] {
  const failures: string[] = [];
  const seen = new Set<string>();
  for (const u of listed) {
    if (seen.has(u.file)) failures.push(`transport user listed twice: ${u.file}`);
    seen.add(u.file);
    if (u.reason.trim() === "") failures.push(`transport user has no reason: ${u.file}`);
    if (!found.includes(u.file)) failures.push(`listed file holds no proposal transport marker: ${u.file}`);
  }
  for (const f of found) if (!seen.has(f)) failures.push(`file names a proposal transport and is not listed: ${f}`);
  return failures;
}
