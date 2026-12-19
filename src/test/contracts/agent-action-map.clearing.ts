import type { OutsideEntry, WriteMethod } from "./agent-action-map.data";

/** Which rows and exclusions clear a write file, as executed cases. `agent-action-map.clearing.test.ts` runs each case
 * through coverageFailures and routeMethodFailures in a temporary root and asserts the stated outcome, and the render
 * prints the same array as the "Clearing cases" table in docs/agent/action-map.md. The doc states no clearing rule that
 * is not a case here. Every text is synthetic. */

/** The server action directive, built so that this file does not hold it. */
const DIRECTIVE = `"${["use", "server"].join(" ")}"`;
const GET = "export async function GET() { return new Response(null); }\n";
const POST = "export async function POST() { return new Response(null, { status: 204 }); }\n";
const INLINE_ACTION = `async function save() {\n  ${DIRECTIVE};\n}\n`;

/** Probe file contents, each with the summary the table prints. */
export const CLEARING_CONTENTS = {
  post: { summary: "a `POST` export", text: POST },
  postDelete: { summary: "`POST` and `DELETE` exports", text: `${POST}export async function DELETE() { return new Response(null); }\n` },
  directivePost: { summary: "a server action directive and a `POST` export", text: `${DIRECTIVE};\n${POST}` },
  getActionComment: { summary: "a `GET` export, an inline server action and `POST` in a comment", text: `${GET}${INLINE_ACTION}// POST goes elsewhere\n` },
  getAction: { summary: "a `GET` export and an inline server action, no write word", text: `${GET}${INLINE_ACTION}` },
  getFetch: { summary: "a `GET` export and `POST` in a `fetch` call, no server action", text: `${GET}export const load = (u: string) => fetch(u, { method: "POST" });\n` },
  getComment: { summary: "a `GET` export and `POST` in a comment", text: `// the child takes POST\n${GET}` },
  directive: { summary: "a server action directive", text: `${DIRECTIVE};\nexport async function save() {}\n` },
} as const;
export type ContentName = keyof typeof CLEARING_CONTENTS;

export type ClearingRow = Readonly<{ handler: string; method: WriteMethod }>;
export type ClearingOutcome =
  | Readonly<{ kind: "passes" }>
  | Readonly<{ kind: "fails"; failures: readonly string[] }>
  | Readonly<{ kind: "throws"; code: string }>;
export type ClearingCase = Readonly<{
  label: string;
  /** Probe files by path, each with a named content. */
  files: Readonly<Record<string, ContentName>>;
  rows: readonly ClearingRow[];
  outside: readonly OutsideEntry[];
  expected: ClearingOutcome;
}>;

/** Every case also holds this rowed `POST` route, so the route inventory runs, as it does on the real tree, and the file
 * that every probe root holds (PROBE_DEFAULT_FILES in agent-action-map.probe.ts). */
export const CLEARING_BASE = { file: "src/app/api/pilot/zz-base/route.ts", content: "post", row: { handler: "src/app/api/pilot/zz-base/route.ts", method: "POST" } } as const;

const API = "src/app/api/pilot/zz/route.ts";
const TSX = "src/app/zz/route.tsx";
const JS = "src/app/api/zz/route.js";
const PAGE = "src/app/pilot/zz/route.ts";
const SLOT = "src/app/api/@s/zz/route.ts";
const ZZ = "src/app/zz/route.ts";
const JSX = "src/app/zz-jsx/route.jsx";
const MJS = "src/app/zz-mjs/route.mjs";
const PRIVATE = "src/app/api/_zz/route.ts";
const ACTION = "src/lib/zz-action.ts";

const passes: ClearingOutcome = { kind: "passes" };
const fails = (...failures: string[]): ClearingOutcome => ({ kind: "fails", failures });
const throws = (code: string): ClearingOutcome => ({ kind: "throws", code });
const row = (handler: string, method: WriteMethod): ClearingRow => ({ handler, method });
const exact = (file: string, reason = "why"): OutsideEntry => ({ prefix: file, reason });
const folder = (file: string): OutsideEntry => ({ prefix: file.slice(0, file.lastIndexOf("/") + 1), reason: "why" });
const one = (file: string, content: ContentName) => ({ [file]: content });

/** The same three clearings for each route file the inventory does not read. */
const unread = (name: string, file: string): ClearingCase[] => [
  { label: `${name}, marker only: a server action row alone`, files: one(file, "getActionComment"), rows: [row(file, "server action")], outside: [],
    expected: fails(`route inventory does not read the rowed file: ${file}`) },
  { label: `${name}, marker only: a file-exact exclusion`, files: one(file, "getActionComment"), rows: [], outside: [exact(file)], expected: passes },
  { label: `${name}, marker only: a folder exclusion`, files: one(file, "getActionComment"), rows: [], outside: [folder(file)], expected: passes },
  { label: `${name}, marker only: a file-exact exclusion with a blank reason`, files: one(file, "getActionComment"), rows: [], outside: [exact(file, " ")],
    expected: fails(`exclusion has no reason: ${file}`) },
  { label: `${name}, no write word: a server action row alone`, files: one(file, "getAction"), rows: [row(file, "server action")], outside: [], expected: passes },
];

export const CLEARING_CASES: readonly ClearingCase[] = [
  { label: "route.ts under src/app/api: a row for each write method", files: one(API, "postDelete"), rows: [row(API, "POST"), row(API, "DELETE")], outside: [], expected: passes },
  { label: "route.ts under src/app/api: a write method without a row", files: one(API, "postDelete"), rows: [row(API, "POST")], outside: [],
    expected: fails(`write method has no row: DELETE ${API}`) },
  { label: "route.ts under src/app/api: a row for a method it does not export", files: one(API, "post"), rows: [row(API, "POST"), row(API, "PUT")], outside: [],
    expected: fails(`row method is not exported: PUT ${API}`) },
  { label: "route.ts under src/app/api: neither a row nor an exclusion", files: one(API, "getActionComment"), rows: [], outside: [],
    expected: fails(`unclassified write file: ${API}`) },
  { label: "route.ts under src/app/api, marker only: a server action row", files: one(API, "getActionComment"), rows: [row(API, "server action")], outside: [], expected: passes },
  { label: "route.ts under src/app/api, marker only: a file-exact exclusion", files: one(API, "getActionComment"), rows: [], outside: [exact(API)], expected: passes },
  { label: "route.ts under src/app/api, marker only: a folder exclusion", files: one(API, "getActionComment"), rows: [], outside: [folder(API)], expected: passes },
  { label: "route.ts under src/app/api, no server action: a server action row", files: one(API, "getFetch"), rows: [row(API, "server action")], outside: [],
    expected: fails(`row file is not a write file: server action ${API}`) },
  { label: "route.ts under src/app/api, POST export: only a server action row", files: one(API, "directivePost"), rows: [row(API, "server action")], outside: [],
    expected: fails(`write method has no row: POST ${API}`) },
  { label: "route.ts under src/app/api, POST export: a file-exact exclusion", files: one(API, "post"), rows: [], outside: [exact(API)],
    expected: fails(`exclusion names a route file with a write method: POST ${API}`) },
  { label: "route.ts under src/app/api, POST export: a folder exclusion", files: one(API, "post"), rows: [], outside: [folder(API)], expected: passes },
  ...unread("route.tsx", TSX),
  ...unread("route.js under src/app/api", JS),
  ...unread("route.ts outside src/app/api", PAGE),
  ...unread("route.jsx", JSX),
  ...unread("route.mjs", MJS),
  { label: "route.ts under src/app/api, a server action and no HTTP method: a server action row", files: one(API, "directive"), rows: [row(API, "server action")], outside: [],
    expected: throws("APIINV006") },
  { label: "route.ts outside src/app/api, marker only: a file-exact exclusion does not cover route.tsx beside it",
    files: { [ZZ]: "getActionComment", [TSX]: "getActionComment" }, rows: [], outside: [exact(ZZ)], expected: fails(`unclassified write file: ${TSX}`) },
  { label: "route.tsx, POST export: a POST row", files: one(TSX, "post"), rows: [row(TSX, "POST")], outside: [],
    expected: fails(`route inventory does not read the rowed file: ${TSX}`) },
  { label: "route.tsx, POST export: a file-exact exclusion", files: one(TSX, "post"), rows: [], outside: [exact(TSX)], expected: passes },
  { label: "route.ts outside src/app/api, POST export: a folder exclusion", files: one(PAGE, "post"), rows: [], outside: [folder(PAGE)], expected: passes },
  { label: "a server action file: a server action row", files: one(ACTION, "directive"), rows: [row(ACTION, "server action")], outside: [], expected: passes },
  { label: "a server action file: neither a row nor an exclusion", files: one(ACTION, "directive"), rows: [], outside: [], expected: fails(`unclassified write file: ${ACTION}`) },
  { label: "a server action file: a write method row", files: one(ACTION, "directive"), rows: [row(ACTION, "POST")], outside: [],
    expected: fails(`row file is not a write file: POST ${ACTION}`, `server action file has no server action row: ${ACTION}`,
      `route inventory does not read the rowed file: ${ACTION}`) },
  { label: "route.ts under src/app/api, directive and POST export: a POST row and a server action row", files: one(API, "directivePost"),
    rows: [row(API, "POST"), row(API, "server action")], outside: [], expected: passes },
  { label: "route.ts under src/app/api, directive and POST export: a POST row only", files: one(API, "directivePost"), rows: [row(API, "POST")], outside: [],
    expected: fails(`server action file has no server action row: ${API}`) },
  { label: "route.tsx, directive and POST export: a POST row and a server action row", files: one(TSX, "directivePost"),
    rows: [row(TSX, "POST"), row(TSX, "server action")], outside: [], expected: fails(`route inventory does not read the rowed file: ${TSX}`) },
  { label: "route.tsx, directive and POST export: a file-exact exclusion", files: one(TSX, "directivePost"), rows: [], outside: [exact(TSX)], expected: passes },
  { label: "an exclusion that covers no write file", files: one(API, "post"), rows: [row(API, "POST")], outside: [exact("src/app/api/pilot/zz-none/")],
    expected: fails("stale exclusion: src/app/api/pilot/zz-none/") },
  { label: "a file both rowed and excluded", files: one(API, "post"), rows: [row(API, "POST")], outside: [folder(API)],
    expected: fails(`write file both rowed and excluded: ${API}`) },
  { label: "a file under two exclusions", files: one(API, "getActionComment"), rows: [], outside: [exact(API), folder(API)],
    expected: fails(`write file under more than one exclusion: ${API}`) },
  { label: "a file-exact exclusion with a blank reason", files: one(API, "getActionComment"), rows: [], outside: [exact(API, " ")],
    expected: fails(`exclusion has no reason: ${API}`) },
  { label: "a file-exact exclusion does not cover a sibling server action file", files: { [API]: "getComment", "src/app/api/pilot/zz/actions.ts": "directive" },
    rows: [], outside: [exact(API)], expected: fails("unclassified write file: src/app/api/pilot/zz/actions.ts") },
  { label: "a file-exact exclusion does not cover a child route file", files: { [API]: "getComment", "src/app/api/pilot/zz/facts/route.ts": "post" },
    rows: [], outside: [exact(API)], expected: fails("unclassified write file: src/app/api/pilot/zz/facts/route.ts") },
  { label: "a parallel-route slot under src/app/api: a server action row", files: one(SLOT, "getActionComment"), rows: [row(SLOT, "server action")], outside: [], expected: throws("APIINV001") },
  { label: "a parallel-route slot under src/app/api: a file-exact exclusion", files: one(SLOT, "getActionComment"), rows: [], outside: [exact(SLOT)], expected: throws("APIINV001") },
  { label: "a parallel-route slot under src/app/api: a folder exclusion", files: one(SLOT, "getActionComment"), rows: [], outside: [folder(SLOT)], expected: throws("APIINV001") },
  { label: "a private folder under src/app/api: a server action row", files: one(PRIVATE, "getActionComment"), rows: [row(PRIVATE, "server action")], outside: [], expected: throws("APIINV001") },
  { label: "a private folder under src/app/api: a file-exact exclusion", files: one(PRIVATE, "getActionComment"), rows: [], outside: [exact(PRIVATE)], expected: throws("APIINV001") },
  { label: "a private folder under src/app/api: a folder exclusion", files: one(PRIVATE, "getActionComment"), rows: [], outside: [folder(PRIVATE)], expected: throws("APIINV001") },
];
