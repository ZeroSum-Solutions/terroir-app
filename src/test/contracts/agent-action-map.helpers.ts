import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// The repo's own route inventory extractor (the one `verify:api-contract` gates).
// It reads `route.ts` files under one source root; this helper runs it once for src/app/api and once
// for each `api` folder that sits under route groups only, and adds no second extractor.
import { discoverRouteOperations } from "../../../scripts/generate-api-route-inventory.mjs";

import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import type { ActionRow, TransportUser } from "./agent-action-map.data";

export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
export const SERVER_ACTION = "server action";

/** Proposal transport markers: the two writer factories, the function migration 0170 defines to create a proposal, and the propose-only client's path and fetch. */
export const TRANSPORT_MARKERS = [
  "createProposalOnlyWriter", "createProposalWriter", "pilot_agent_propose", "PROPOSE_RPC_PATH", "proposalOnlyFetch",
] as const;

export type Handler = Readonly<{ file: string; method: string }>;

const posix = (p: string) => p.split(path.sep).join("/");
const keyOf = (h: Handler) => `${h.method} ${h.file}`;
const isTestFile = (name: string) => /\.(test|spec)\./.test(name);
const USE_SERVER = /["'`]use server["'`]/;

type RouteOp = { method: string; path: string; source: { file: string } };

const isGroup = (name: string) => /^\([^/()]+\)$/.test(name);
const isDynamic = (segment: string) => /^\[.+\]$/.test(segment);

/** A pilot URL, or one a dynamic segment right after /api could serve (such as /api/[area]/x). */
function mayServePilot(urlPath: string): boolean {
  if (urlPath === "/api/pilot" || urlPath.startsWith("/api/pilot/")) return true;
  const second = urlPath.split("/")[2];
  return second !== undefined && isDynamic(second);
}

/** `src/app/api` plus every `api` folder reached through route groups only, such as `src/app/(g)/api`. */
export function apiSourceRoots(root: string): string[] {
  const roots = ["src/app/api"];
  const visit = (rel: string) => {
    const dir = path.join(root, rel);
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!isGroup(entry.name) && !(rel !== "src/app" && entry.name === "api")) continue;
      if (entry.isSymbolicLink()) throw new Error(`symbolic link under src/app is not supported: ${rel}/${entry.name}`);
      if (!entry.isDirectory()) continue;
      if (isGroup(entry.name)) visit(`${rel}/${entry.name}`);
      else roots.push(`${rel}/${entry.name}`);
    }
  };
  visit("src/app");
  return roots;
}

/** Every pilot write the shared inventory reports: by URL, or by file under src/app/api/pilot/. */
export function discoverRouteWrites(root: string): Handler[] {
  return apiSourceRoots(root).flatMap((sourceRoot) => {
    const { operations } = discoverRouteOperations({ projectRoot: root, sourceRoot }) as { operations: RouteOp[] };
    return operations
      .filter((op) => (WRITE_METHODS as readonly string[]).includes(op.method))
      .filter((op) => mayServePilot(op.path) || op.source.file.startsWith("src/app/api/pilot/"))
      .map((op) => ({ file: op.source.file, method: op.method }));
  });
}

/** Every non-test file under `dir`, sorted; a symbolic link throws. */
function walk(dir: string, label: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`symbolic link under ${label} is not supported: ${full}`);
      if (entry.isDirectory()) return entry.name === "__tests__" || entry.name === "node_modules" ? [] : walk(full, label);
      return entry.isFile() && !isTestFile(entry.name) ? [full] : [];
    });
}

/** Fails closed on text: any file under src/app/pilot with the directive anywhere in it, in any extension. */
export function discoverServerActionFiles(root: string): Handler[] {
  return walk(path.join(root, "src/app/pilot"), "src/app/pilot")
    .filter((file) => USE_SERVER.test(readFileSync(file, "utf8")))
    .map((file) => ({ file: posix(path.relative(root, file)), method: SERVER_ACTION }));
}

export const discoverHandlers = (root: string): Handler[] => [...discoverRouteWrites(root), ...discoverServerActionFiles(root)];

/** Non-test files under src/ whose text holds a proposal transport marker. */
export function discoverTransportFiles(root: string): string[] {
  return walk(path.join(root, "src"), "src")
    .filter((file) => {
      const text = readFileSync(file, "utf8");
      return TRANSPORT_MARKERS.some((m) => text.includes(m));
    })
    .map((file) => posix(path.relative(root, file)));
}

/** Handlers against rows, both directions, each key once. */
export function compareHandlers(handlers: readonly Handler[], rows: readonly Pick<ActionRow, "handler" | "method">[]): string[] {
  const failures: string[] = [];
  const known = new Set<string>();
  for (const h of handlers) {
    if (known.has(keyOf(h))) failures.push(`handler discovered twice: ${keyOf(h)}`);
    known.add(keyOf(h));
  }
  const seen = new Set<string>();
  for (const r of rows) {
    const k = keyOf({ file: r.handler, method: r.method });
    if (seen.has(k)) failures.push(`duplicate row for ${k}`);
    seen.add(k);
    if (!known.has(k)) failures.push(`row names a handler that does not exist: ${k}`);
  }
  for (const k of known) if (!seen.has(k)) failures.push(`write handler has no row: ${k}`);
  return failures;
}

/** The yes column: kinds present exactly on yes rows, and every kind named by a yes row, compared as typed values. */
export function checkKinds(rows: readonly ActionRow[], allKinds: readonly string[] = PROPOSAL_KINDS): string[] {
  const failures: string[] = [];
  for (const r of rows) {
    const k = keyOf({ file: r.handler, method: r.method });
    if (r.assistantCanPropose && r.kinds.length === 0) failures.push(`yes row has no kinds: ${k}`);
    if (!r.assistantCanPropose && r.kinds.length > 0) failures.push(`no row has kinds: ${k}`);
    for (const kind of r.kinds) if (!allKinds.includes(kind)) failures.push(`unknown kind ${String(kind)}: ${k}`);
  }
  for (const kind of allKinds) {
    if (!rows.some((r) => r.assistantCanPropose && (r.kinds as readonly string[]).includes(kind))) failures.push(`no yes row has the proposal kind ${kind}`);
  }
  return failures;
}

/** The allowlist against the tree, both directions, each file once. */
export function compareTransportUsers(found: readonly string[], listed: readonly Pick<TransportUser, "file">[]): string[] {
  const failures: string[] = [];
  const seen = new Set<string>();
  for (const u of listed) {
    if (seen.has(u.file)) failures.push(`transport user listed twice: ${u.file}`);
    seen.add(u.file);
    if (!found.includes(u.file)) failures.push(`listed file holds no proposal transport marker: ${u.file}`);
  }
  for (const f of found) if (!seen.has(f)) failures.push(`file names a proposal transport and is not listed: ${f}`);
  return failures;
}
