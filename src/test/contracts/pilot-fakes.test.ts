// @vitest-environment node
// A lane may land its fake itself (scripts/local/land-slice.mjs), so the app may use one only in a route, behind the
// development switch. Otherwise a rule in a file named fake-rules.ts would reach people without the lead's review. This
// reads the names of files under src. It refuses a loaded name that is put together while the app runs. Tests are free
// to use a fake. A lane's invented data (demo.ts) stays out of the app in the same way, with no switch.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
/** A path in quotes, whatever uses it: an import, an export, an import(), a mock, a template or a comment. */
const QUOTED = /["'`]((?:\.{1,2}|@)\/[^"'`\n]+)["'`]/g;
/** The same as the compiler reads it, so that a lone quote in a comment before it hides nothing. */
function written(file: string, text: string): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) names.push(node.text);
    else if (ts.isTemplateExpression(node)) names.push(node.getText().slice(1, -1));
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return names.filter((name) => /^(?:\.{1,2}|@)\//.test(name));
}
/** What an import() or a require() loads when that is not one plain name: nobody can tell from here that it is no fake. */
function putTogether(file: string, text: string): string[] {
  const loads: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /^(import|require)$/.test(node.expression.getText())) loads.push(...node.arguments.slice(0, 1).filter((name) => !ts.isStringLiteralLike(name)).map((name) => name.getText()));
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return loads;
}
/** What only tests run. */
const TEST_ONLY = /^src\/test\/|\.test$|[/.-]test-helpers?$/;
/** A name in a lane's folder that ends in a part put together while the app runs: it could be a fake. */
const UNREADABLE = /^src\/domains\/pilot\/.*\$\{[^/]*$/;
const FAKE = /^src\/domains\/pilot\/[^/]+\/fake(-[a-z0-9]+)*$/;

/** The steps that `pnpm demo:consumer` sends, in one file or split over several, and their shape. */
const DEMO = /^src\/(?:domains\/pilot\/[^/]+\/demo(?:-[a-z0-9]+)*|lib\/pilot\/demo)$/;

const GUARD = "if (!pilotFakesOn()) return notReady();";
const LOADED = /^@\/domains\/pilot\/[a-z]+\/fake(-[a-z0-9]+)*$/;

/** The switch (src/lib/pilot/fakes.ts) is a statement of a function around `load`, and stands before the statement that holds it. */
function behindSwitch(load: ts.Node): boolean {
  for (let inner = load, outer = load.parent; outer; inner = outer, outer = outer.parent) {
    if (ts.isFunctionDeclaration(outer)) return false; // It can be called from above its own line, so before a switch around it.
    if (!ts.isBlock(outer) || !ts.isFunctionLike(outer.parent)) continue;
    const before = outer.statements.slice(0, outer.statements.indexOf(inner as ts.Statement));
    if (before.some((statement) => statement.getText() === GUARD)) return true;
  }
  return false;
}

/** A route's text without the name of each fake that it loads behind the switch. */
function withoutGuardedLoads(file: string, text: string): string {
  const spans: [start: number, end: number][] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [name] = node.arguments;
      if (name && ts.isStringLiteral(name) && LOADED.test(name.text) && behindSwitch(node)) spans.push([name.getStart(), name.end]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return spans.reduceRight((rest, [start, end]) => rest.slice(0, start) + rest.slice(end), text);
}

const bare = (file: string) => file.replace(/\.[jt]sx?$/, "");

/** The fakes, demo files and test files that this file names and may not. */
function misused(file: string, text: string): string[] {
  const from = bare(file);
  if (TEST_ONLY.test(from)) return [];
  const checked = from.startsWith("src/app/api/pilot/") ? withoutGuardedLoads(file, text) : text;
  const found = new Set([...[...checked.matchAll(QUOTED)].map(([, name]) => name), ...written(file, checked)]);
  const names = [...found].map((name) =>
    bare(name.startsWith("@/") ? path.posix.join("src", name.slice(2)) : path.posix.join(path.posix.dirname(file), name)));
  const refused = names.filter((name) => ((FAKE.test(name) || UNREADABLE.test(name) || TEST_ONLY.test(name)) && !FAKE.test(from)) || (DEMO.test(name) && !DEMO.test(from)));
  return refused.length > 0 || FAKE.test(from) ? refused : putTogether(file, checked);
}

const WHY = "The app may never name a demo file, and a fake or a test file only behind a route's development switch, not even in a comment: write `fake.ts` "
  + `without a path there. In a route, write \`${GUARD}\` just so, as a statement of the function itself, before the load in that function.`;

describe("the app uses a lane's fake only behind the development switch", () => {
  it("holds for every file under src", () => {
    const files = readdirSync(path.join(ROOT, "src"), { recursive: true, encoding: "utf8" })
      .map((name) => `src/${name.split(path.sep).join("/")}`).filter((name) => /\.[jt]sx?$/.test(name));
    expect(files.filter((name) => FAKE.test(bare(name))).length).toBeGreaterThan(0);
    expect(files.flatMap((name) => misused(name, readFileSync(path.join(ROOT, name), "utf8")).map((found) => `${name}: ${found}`)), WHY).toEqual([]);
  });

  const route = "src/app/api/pilot/inbox/route.ts";
  const load = 'const { createFake } = await import("@/domains/pilot/inbox/fake");';
  it.each([
    [route, `export async function GET() { ${GUARD} ${load} }\nexport async function POST() { ${GUARD} ${load} }`],
    ["src/app/api/pilot/inbox/inbox-http.ts", `async function read() { return realRead(); }\nconst send = async () => { ${GUARD}\n// the same function\n${load} };`],
    [route, `export const GET = handle(async () => { ${GUARD} return answer(async () => { ${load} }); });`],
    ["src/domains/pilot/inbox/fake.ts", 'import { notices } from "./fake-notices";'],
    ["src/domains/pilot/inbox/fake-notices.test.ts", 'import { notices } from "./fake-notices";\nimport { hands } from "./hands.test-helper";'],
    [route, `export async function GET() { ${GUARD} await import("@/domains/pilot/inbox/fake-notices"); }`],
    ["src/domains/pilot/inbox/port.test.ts", 'import { createFake } from "./fake";\nimport { hands } from "./hands.test-helper";'],
    ["src/app/pilot/inbox/inbox-test-helpers.ts", 'import { createFake } from "@/domains/pilot/inbox/fake";'],
    ["src/domains/pilot/inbox/rules.ts", 'import { canContact } from "./port"; // never "fake"'],
    ["src/domains/pilot/inbox/demo.ts", 'import type { DemoStep } from "@/lib/pilot/demo";\nimport { inboxCommandSchema } from "./port";\nimport { letters } from "./demo-letters";'],
    ["src/domains/pilot/inbox/demo-letters.ts", 'import type { DemoStep } from "@/lib/pilot/demo";'],
  ])("allows it in %s", (file, text) => expect(misused(file, text)).toEqual([]));

  it.each([
    ["a route that never asks for the switch", route, load],
    ["a route where only one handler asks", route, `export async function GET() { ${load} }\nexport async function POST() { ${GUARD} ${load} }`],
    ["a route that asks too late", route, `${load} ${GUARD}`],
    ["a route that asks the wrong way round", route, `if (pilotFakesOn()) return notReady(); ${load}`],
    ["a route that always loads it", route, `import { createFake } from "@/domains/pilot/inbox/fake";\n${GUARD}`],
    ["a route that always loads a part of it", route, `import { canContact } from "@/domains/pilot/inbox/fake-rules";\n${GUARD}`],
    ["a route that asks in another function", route, `export async function GET() { ${GUARD} return port(); }\nconst port = async () => { ${load} };`],
    ["a route where only the first handler asks", route, `export const GET = handle(async () => { ${GUARD} ${load} });\nexport const POST = handle(async () => { ${load} });`],
    ["a route that no longer asks", route, `export async function GET() {\n// ${GUARD}\n${load} }`],
    ["a route that asks some requests only", route, `export async function GET() { if (preview) { ${GUARD} } ${load} }`],
    ["a route that asks in a callback", route, `export async function GET() { const later = () => { ${GUARD} }; ${load} }`],
    ["a route that asks after it calls the loader", route, `export async function GET() { const fake = await open(); ${GUARD} return fake; async function open() { ${load} } }`],
    ["a route that loads it as the file is read", route, `export async function GET() { ${GUARD} }\n${load}`],
    ["the port", "src/domains/pilot/inbox/port.ts", 'export * from "./fake-rules";'],
    ["a rule", "src/domains/pilot/inbox/rules.ts", 'export { canContact } from "./fake-rules.ts";'],
    ["a screen", "src/app/pilot/inbox/page.tsx", "const rules = await import(`@/domains/pilot/${lane}/fake`);"],
    ["a screen, by a name put together", "src/app/pilot/inbox/page.tsx", "const rules = await import(`@/domains/pilot/inbox/fake-${part}`);"],
    ["a rule, by a name put together", "src/domains/pilot/inbox/rules.ts", "const rules = await import(`./${part}`);"],
    ["a screen, by a name that begins with a part put together", "src/app/pilot/inbox/page.tsx", "const rules = await import(`${lane}/fake`);"],
    ["a screen, by a name in two pieces", "src/app/pilot/inbox/page.tsx", 'const rules = await import("@/domains/pilot/inbox/" + "fake");'],
    ["a screen, by a name over several lines", "src/app/pilot/inbox/page.tsx", "const rules = await import(`@/domains/pilot/inbox/${\npart\n}`);"],
    ["a screen, by a name from elsewhere", "src/app/pilot/inbox/page.tsx", "const rules = await import(lane);"],
    ["a screen, after a comment with a lone quote", "src/app/pilot/inbox/page.tsx", '/* "@/ */ import { rules } from "@/domains/pilot/inbox/fake-rules";'],
    ["a page, through a test", "src/app/pilot/inbox/page.tsx", 'import { canContact } from "@/domains/pilot/inbox/fake-rules.test";'],
    ["a page, by a roundabout path", "src/app/pilot/inbox/page.tsx", 'import { canContact } from "@/domains/pilot/people/../inbox/fake-rules";'],
    ["an adapter", "src/adapters/pilot/inbox/store.ts", 'import { notices } from "@/domains/pilot/inbox/fake-notices";'],
    ["a route that shows a lane's demo", route, `${GUARD}\nconst { demo } = await import("@/domains/pilot/inbox/demo");`],
    ["a page that shows a part of a demo", "src/app/pilot/inbox/page.tsx", 'import { letters } from "@/domains/pilot/inbox/demo-letters";'],
    ["a fake that shows a demo", "src/domains/pilot/inbox/fake.ts", 'import { demo } from "./demo";'],
    ["a demo that takes from a fake", "src/domains/pilot/inbox/demo.ts", 'import { notices } from "./fake";'],
    ["an adapter, through a test helper", "src/adapters/pilot/inbox/store.ts", 'import { rules } from "@/domains/pilot/inbox/hands.test-helper";'],
  ])("refuses it in %s", (_what, file, text) => expect(misused(file, text)).toHaveLength(1));
});
