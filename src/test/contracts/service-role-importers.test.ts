// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { clientExports, codeOnly, hasOwnReader } from "./server-key-scan";

const SRC = path.resolve(process.cwd(), "src");
const KEY = /\/service-role(?:\.[cm]?[jt]sx?)?["'`]|\bSUPABASE_SERVICE_ROLE_KEY\b/u;
/** A function's name in quotes, however it reaches the database client. Only `readPublic(` may hold one; its type is in public-read.ts. */
const NAMED = /(?<!\breadPublic(?:<[^>]*>)?\(\s*)["'`]public_/u;
const ADDRESS = /\brest\/v1\/rpc/u;
const READER = /\breadPublic\b/u;
/** Two lanes have work no signed-in function can do: People makes a member's account, and Media moves a photo's bytes. */
const KEY_LANES = /^adapters\/pilot\/(?:people|media)\//u;

const isSource = (name: string) => /\.[cm]?[jt]sx?$/u.test(name) && !/\.(?:test|test-helper)\.[cm]?[jt]sx?$/u.test(name) && !name.startsWith("test/");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(isSource).flatMap((name) => {
  const text = readFileSync(path.join(SRC, name), "utf8");
  return [KEY, /\bpublic_/u, ADDRESS, READER].some((pattern) => pattern.test(text)) ? [{ name, text: codeOnly(name, text) }] : [];
});
const holding = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ name }) => name).sort();

/** The server's own database key skips row security, so each file that can use it is named here. A new one is a request to lane P. */
it("lets only these files use the server's own database key", () => {
  expect(holding(KEY).filter((name) => !KEY_LANES.test(name))).toEqual([
    "app/(app)/team/(index)/page.tsx", "app/api/cellar-health/recompute/route.ts", "app/api/dev-login/route.ts", "app/api/health/route.ts",
    "app/api/import/batches/[id]/revert/route.ts", "app/api/import/batches/route.ts", "app/api/open-bottles/route.ts", "app/api/pour/route.ts",
    "app/api/pricing-recommendations/recompute/route.ts", "app/api/team/accept-invite/route.ts", "app/list/[slug]/page.tsx",
    "domains/custody/stock-page.ts", "lib/pilot/public-read.ts", "lib/supabase/service-role.ts", "lib/team/restaurant-member-names.ts", "worker/index.ts",
  ]);
});

it("keeps the key inside the two lanes' own files: none hands the client on", () => {
  expect(clientExports(holding(KEY).filter((name) => KEY_LANES.test(name)).map((name) => `src/${name}`))).toEqual([]);
});

it("lets only the consumer reader call a public_* function, after the age check", () => {
  expect(holding(NAMED)).toEqual(["lib/pilot/public-read.ts"]);
  expect(holding(ADDRESS)).toEqual(["adapters/agents/proposal-only-client.ts"]);
  // Another `readPublic` would make no age check.
  expect(files.filter(({ name, text }) => hasOwnReader(name, text)).map(({ name }) => name)).toEqual(["lib/pilot/public-read.ts"]);
  expect(files.find(({ name }) => name === "lib/pilot/public-read.ts")?.text.match(/^export (?!type )[^(<]*/gmu))
    .toEqual(["export async function ageStanding", "export async function openAccountReader", "export async function openConsumerReader", "export async function readOwnFirst"]);
});

it("reads every kind of source file, and no test", () => {
  for (const kind of ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"]) {
    expect([isSource(`lib/x.${kind}`), isSource(`lib/x.test.${kind}`)], kind).toEqual([true, false]);
    expect(KEY.test(codeOnly(`x.${kind}`, `import { createServiceRoleClient } from "../supabase/service-role.${kind}";`)), kind).toBe(true);
  }
});

it("sees each of these ways round it, and nothing in a comment", () => {
  const seen = (text: string) => [...[KEY, NAMED, ADDRESS].map((pattern) => pattern.test(codeOnly("x.ts", text))), hasOwnReader("x.ts", text)];
  expect(seen('const all = accept.includes("image/*"); await import("@/lib/supabase/service-role"); /** ends */')).toEqual([true, false, false, false]);
  expect(seen('const NAME = "public_wine_page"; client.rpc(NAME);')).toEqual([false, true, false, false]);
  expect(seen('fetch(new URL("rest/v1/rpc/" + name, url));')).toEqual([false, false, true, false]);
  expect(seen('const readPublic = (name: string) => client.rpc(name); readPublic("public_wine_page");')).toEqual([false, false, false, true]);
  expect(seen('// "public_x" /rest/v1/rpc readPublic\n/* "@/lib/supabase/service-role" */\nreader.readPublic("public_wine_page", {}, page);')).toEqual([false, false, false, false]);
});

it.each([
  ["a property", 'const reader = { readPublic: (name) => client.rpc(name) };'], ["a property in quotes", 'const reader = { "readPublic": call };'],
  ["a short property", "send({ readPublic });"], ["a method", "class Reader { readPublic(name) { return client.rpc(name); } }"],
  ["a class's field", "class Reader { readPublic = call; }"], ["a parameter", "function page(readPublic) { return readPublic(NAME); }"],
  ["a renamed import", 'import { call as readPublic } from "./call";'], ["a renamed name", "const { call: readPublic } = client;"],
  ["a name taken out", "const { readPublic } = client;"], ["a function", "function readPublic(name) { return client.rpc(name); }"],
  ["a place that is set", "reader.readPublic = call;"],
])("refuses another readPublic: %s", (_what, text) => { expect(hasOwnReader("x.ts", text)).toBe(true); });
it("lets a helper name the reader's own type", () => { expect(hasOwnReader("x.ts", 'type Read = Pick<ConsumerReader, "readPublic"> | ConsumerReader["readPublic"];')).toBe(false); });

it("refuses each of these ways to hand the server's client on, and lets a lane work with it", () => {
  const start = 'import { createServiceRoleClient } from "@/lib/supabase/service-role";\nimport type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";\n';
  const bad = {
    "again.ts": 'export { createServiceRoleClient as open } from "@/lib/supabase/service-role";', "all.mjs": 'export * from "@/lib/supabase/service-role";',
    "named-all.ts": 'export * as server from "@/lib/supabase/service-role";', "whole.cjs": 'module.exports = require("@/lib/supabase/service-role");', "whole.cts": `${start}const db = createServiceRoleClient(); export = db;`,
    "frozen.ts": `${start}export const server: Readonly<{ db: ReceivingDb }> = Object.freeze({ db: createServiceRoleClient()! });`,
    "client.ts": `${start}const db = createServiceRoleClient(); export { db };`, "function.ts": `${start}export function open(): ReceivingDb | null { const db = createServiceRoleClient(); return db; }`,
    "later.ts": `${start}export default async () => createServiceRoleClient();`, "inside.ts": `${start}export const box = { get db() { return createServiceRoleClient(); } };`,
    "class.ts": `${start}export class Accounts { db = createServiceRoleClient(); }`, "bucket.ts": `${start}export const photos = () => createServiceRoleClient()?.storage.from("photos");`,
    "one-method.ts": `${start}export const open = (): Pick<ReceivingDb, "rpc"> => createServiceRoleClient()!;`,
    "caller.ts": `${start}export const withServer = <T>(work: (db: ReceivingDb) => T) => work(createServiceRoleClient()!);`,
  };
  const good = {
    "upload.ts": `${start}export async function upload(name: string, bytes: Blob) { const db = createServiceRoleClient(); return db ? db.storage.from("photos").upload(name, bytes) : null; }`,
    "account.ts": `${start}const open = () => createServiceRoleClient()!; export async function make(email: string) { const { data, error } = await open().auth.admin.createUser({ email }); return { user: data.user, error }; }`,
    "given.ts": `${start}export async function read(db: ReceivingDb) { return db.rpc("read_my_membership"); } export class Accounts { #db = createServiceRoleClient(); async names() { return (await this.#db?.from("actors").select("id"))?.data; } }`,
    "private.ts": `${start}export class Accounts { #open() { return createServiceRoleClient()!; } async remove(id: string) { await this.#open().auth.admin.deleteUser(id); } }`,
    "on-its-way.ts": `${start}export const photo = (name: string) => createServiceRoleClient()!.storage.from("photos").download(name); export const done = (db: ReceivingDb) => db.rpc("finish");`,
    "port.ts": `${start}export * as port from "@/domains/pilot/people/port"; export const images = () => import("node:path");`,
  };
  const at = (name: string) => `src/adapters/pilot/people/${name}`;
  const found = clientExports([], Object.fromEntries(Object.entries({ ...bad, ...good }).map(([name, text]) => [at(name), text])));
  expect(found.map((line) => line.split(":")[0])).toEqual(Object.keys(bad).map(at));
});
