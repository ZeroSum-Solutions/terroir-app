// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const SRC = path.resolve(process.cwd(), "src");
const KEY = /\/service-role(?:\.[jt]sx?)?["'`]|\bSUPABASE_SERVICE_ROLE_KEY\b/u;
/** A function's name in quotes, however it reaches the database client. Only `readPublic(` may hold one; its type is in public-read.ts. */
const NAMED = /(?<!\breadPublic(?:<[^>]*>)?\(\s*)["'`]public_/u;
const ADDRESS = /\brest\/v1\/rpc/u;
/** Another `readPublic` would make no age check. */
const OWN_READER = /\b(?:const|let|var|function)\s+readPublic\b/u;

/** The compiler's own print of the code without its comments, so a file may talk about the key or a function, and "image/*" hides nothing. */
function code(name: string, text: string): string {
  if (![KEY, /\bpublic_/u, ADDRESS, /\breadPublic\b/u].some((pattern) => pattern.test(text))) return "";
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  return ts.createPrinter({ removeComments: true }).printFile(source);
}
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.tsx?$/u.test(name) && !/\.(?:test|test-helper)\.tsx?$/u.test(name) && !name.startsWith("test/"))
  .map((name) => ({ name, text: code(name, readFileSync(path.join(SRC, name), "utf8")) }));
const holding = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ name }) => name).sort();

/**
 * The server's own database key skips row security, so each file that can use it is named here. A new one is a request to
 * lane P. Two lanes have work no signed-in function can do: People makes a member's account, and Media moves a photo's bytes.
 */
it("lets only these files use the server's own database key", () => {
  expect(holding(KEY).filter((name) => !/^adapters\/pilot\/(?:people|media)\//u.test(name))).toEqual([
    "app/(app)/team/(index)/page.tsx", "app/api/cellar-health/recompute/route.ts", "app/api/dev-login/route.ts", "app/api/health/route.ts",
    "app/api/import/batches/[id]/revert/route.ts", "app/api/import/batches/route.ts", "app/api/open-bottles/route.ts", "app/api/pour/route.ts",
    "app/api/pricing-recommendations/recompute/route.ts", "app/api/team/accept-invite/route.ts", "app/list/[slug]/page.tsx",
    "domains/custody/stock-page.ts", "lib/pilot/public-read.ts", "lib/supabase/service-role.ts", "lib/team/restaurant-member-names.ts", "worker/index.ts",
  ]);
});

it("lets only the consumer reader call a public_* function, after the age check", () => {
  expect(holding(NAMED)).toEqual(["lib/pilot/public-read.ts"]);
  expect(holding(ADDRESS)).toEqual(["adapters/agents/proposal-only-client.ts"]);
  expect(holding(OWN_READER)).toEqual(["lib/pilot/public-read.ts"]);
  expect(files.find(({ name }) => name === "lib/pilot/public-read.ts")?.text.match(/^export (?!type )[^(<]*/gmu))
    .toEqual(["export async function ageStanding", "export async function openAccountReader", "export async function openConsumerReader", "export async function readOwnFirst"]);
});

it("sees each of these ways round it, and nothing in a comment", () => {
  const seen = (text: string) => [KEY, NAMED, ADDRESS, OWN_READER].map((pattern) => pattern.test(code("x.ts", text)));
  expect(seen('const all = accept.includes("image/*"); await import("@/lib/supabase/service-role"); /** ends */')).toEqual([true, false, false, false]);
  expect(seen('import { createServiceRoleClient } from "../supabase/service-role.js";')).toEqual([true, false, false, false]);
  expect(seen('const NAME = "public_wine_page"; client.rpc(NAME);')).toEqual([false, true, false, false]);
  expect(seen('fetch(new URL("rest/v1/rpc/" + name, url));')).toEqual([false, false, true, false]);
  expect(seen('const readPublic = (name: string) => client.rpc(name); readPublic("public_wine_page");')).toEqual([false, false, false, true]);
  expect(seen('// "public_x" /rest/v1/rpc\n/* "@/lib/supabase/service-role" */\nreader.readPublic("public_wine_page", {}, page);')).toEqual([false, false, false, false]);
});
