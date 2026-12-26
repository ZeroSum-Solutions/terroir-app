// A small production Next.js server for contracts that must see what a client really receives.
// It has its own folder and build output, but the repository's own proxy, next.config, root layout and
// route handlers, so the headers are joined by Next itself and not by a test. The upstream data service
// is a stand-in on loopback with invented rows: this proves the web layer, never the database.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

const ROOT = process.cwd();
const NEXT = path.join(ROOT, "node_modules/next/dist/bin/next");
const COOKIE = "terroir-header-contract";
const BUILD_MS = 120_000;
const START_MS = 30_000;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [USER, ACTOR, BUSINESS, VENUE, PERSONAL, BOTTLE, PHOTO, RECEIPT, PACKAGE] = Array.from({ length: 9 }, (_, n) => id(n + 1));
export const PHOTO_ID = PHOTO;
export const PHOTO_BYTES = readFileSync(path.join(ROOT, "src/app/icon.png"));

/** A signed-in session cookie the stand-in accepts. It holds no real token. */
export const SESSION_COOKIE = `${COOKIE}=base64-${Buffer.from(JSON.stringify({
  access_token: "synthetic", refresh_token: "synthetic", token_type: "bearer", expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: USER },
})).toString("base64url")}`;

/** Rows the stand-in returns for one table, chosen by the filters the app sent. */
function rows(table: string, query: URLSearchParams): unknown[] {
  const business = [query.get("kind"), query.get("tenant_kind")].includes("eq.business");
  switch (table) {
    case "actors": return [{ id: ACTOR, auth_user_id: USER, disabled_at: null }];
    case "scope_grants": return [business
      ? { actor_id: ACTOR, tenant_id: BUSINESS, tenant_kind: "business", scope_kind: "business_all", venue_id: null, role_label: "owner", can_view_catalog: true, revoked_at: null }
      : { actor_id: ACTOR, tenant_id: PERSONAL, tenant_kind: "personal", scope_kind: "personal", venue_id: null, can_manage_collection: true, revoked_at: null }];
    case "tenants": return [business ? { id: BUSINESS, name: "Example Bistro" } : { id: PERSONAL, name: "Example Cellar", kind: "personal" }];
    case "venues": return [{ id: VENUE, business_id: BUSINESS, name: "Example Room" }];
    case "personal_contexts": return [{ id: PERSONAL, owner_actor_id: ACTOR }];
    case "collection_photos": return [{
      id: PHOTO, owner_tenant_id: PERSONAL, bottle_id: BOTTLE, object_path: `${PERSONAL}/${BOTTLE}/label.png`,
      sha256: createHash("sha256").update(PHOTO_BYTES).digest("hex"), mime_type: "image/png", byte_size: PHOTO_BYTES.length,
      captured_at: "2026-01-02T12:00:00.000Z", semantics: "label",
    }];
    // The export asks for the last line it read and those after it, in an `or` filter: that is this one line again.
    case "pilot_receipt_history": return (query.has("or") && !query.get("or")!.includes(`package_id.gte.${PACKAGE}`)) || (query.get("offset") ?? "0") !== "0" ? [] : [{
      receipt_id: RECEIPT, owner_tenant_id: BUSINESS, venue_id: VENUE, source_ref: "EXAMPLE-1", received_at: "2026-01-02T12:00:00.000Z",
      corrects_receipt_id: null, package_id: PACKAGE, package_count: 6, package_volume_ml: 750,
      identity_snapshot: { producer_name: "Example Producer", wine_name: "Example Red", vintage_kind: "year", vintage_year: 2020 },
      reversed: false, reversed_at: null, correction_event_id: null,
    }];
    default: return [];
  }
}

async function startUpstream(): Promise<Server> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
    };
    if (url.pathname === "/auth/v1/user") return send({ id: USER, aud: "authenticated", role: "authenticated" });
    if (url.pathname.startsWith("/storage/v1/object/")) {
      response.writeHead(200, { "Content-Type": "image/png" }).end(PHOTO_BYTES);
      return;
    }
    const found = rows(url.pathname.replace("/rest/v1/", ""), url.searchParams);
    if (request.headers.accept?.includes("vnd.pgrst.object")) return send(found[0]);
    return send(found, { "Content-Range": `0-${Math.max(found.length - 1, 0)}/${found.length}` });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject).listen(0, "127.0.0.1", resolve); });
  return server;
}

/** Thin files that re-export the real modules. Next must read `config` from the proxy itself, so that is a copy. */
function writeApp(dir: string): void {
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  write("package.json", '{ "private": true }\n');
  write("tsconfig.json", '{ "extends": "../../tsconfig.json", "compilerOptions": { "paths": { "@/*": ["../../src/*"] } }, "include": ["src"] }\n');
  // Types are checked by the repository's own type check.
  write("next.config.ts", 'import nextConfig from "../../next.config";\nexport default { ...nextConfig, typescript: { ignoreBuildErrors: true } };\n');
  write("src/app/layout.tsx", 'export { default, metadata, viewport } from "@/app/layout";\n');
  write("src/app/login/page.tsx", 'export { default, metadata } from "@/app/login/page";\n');
  write("src/app/login/reset/page.tsx", 'export { default, metadata } from "@/app/login/reset/page";\n');
  for (const route of ["health", "pilot/receiving/export", "pilot/collection/photo"]) {
    write(`src/app/api/${route}/route.ts`, `export { GET } from "@/app/api/${route}/route";\nexport const dynamic = "force-dynamic";\n`);
  }
  // Says what a lane's route would see. The server below is started with the lane fakes switched on.
  write("src/app/api/pilot/wines/route.ts", 'import { pilotFakesOn } from "@/lib/pilot/fakes";\nexport const dynamic = "force-dynamic";\nexport function GET() { return Response.json({ fakes: pilotFakesOn(), asked: process.env.TERROIR_PILOT_FAKES }); }\n');
  copyFileSync(path.join(ROOT, "src/proxy.ts"), path.join(dir, "src/proxy.ts"));
  mkdirSync(path.join(dir, "public"));
  for (const file of ["sw.js", "offline.html"]) copyFileSync(path.join(ROOT, "public", file), path.join(dir, "public", file));
}

/** Runs until `done` matches the output or the child ends, and fails with that output when time runs out. */
function runNext(dir: string, args: string[], env: NodeJS.ProcessEnv, ms: number, done?: RegExp) {
  const child = spawn(process.execPath, [NEXT, ...args], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  const finished = new Promise<RegExpExecArray | null>((resolve, reject) => {
    let output = "";
    const fail = (why: string) => { child.kill("SIGKILL"); reject(new Error(`next ${args[0]} ${why}:\n${output.slice(-4000)}`)); };
    const timer = setTimeout(() => fail(`did not finish in ${ms} ms`), ms);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const match = done?.exec(output);
      if (match) { clearTimeout(timer); resolve(match); }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("error", (error) => { clearTimeout(timer); fail(error.message); });
    child.once("exit", (code) => { clearTimeout(timer); if (code === 0 && !done) resolve(null); else fail(`ended with ${code}`); });
  });
  return { child, finished };
}

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise<void>((resolve) => { child.once("exit", () => resolve()); });
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
  await ended;
  clearTimeout(force);
}

export type ProductionServer = { origin: string; close(): Promise<void> };

/** Builds and starts the server for one public origin. Always `close()` it. */
export async function startProductionServer(publicOrigin: string): Promise<ProductionServer> {
  mkdirSync(path.join(ROOT, ".tmp"), { recursive: true });
  const dir = mkdtempSync(path.join(ROOT, ".tmp", "production-server-"));
  let upstream: Server | undefined;
  let child: ChildProcess | undefined;
  const close = async () => {
    await stop(child);
    upstream?.closeAllConnections();
    upstream?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    writeApp(dir);
    upstream = await startUpstream();
    // Nothing is inherited but the basics, so no real address or key can reach this server.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_APP_URL: publicOrigin, TERROIR_PILOT_FAKES: "on",
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic", NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME: COOKIE,
    };
    const build = runNext(dir, ["build"], env, BUILD_MS);
    child = build.child;
    await build.finished;
    // Started as if someone had asked for a development server: what the build has settled must not follow that.
    const server = runNext(dir, ["start", "-H", "127.0.0.1", "-p", "0"], { ...env, NODE_ENV: "development" }, START_MS, /http:\/\/127\.0\.0\.1:(\d+)[\s\S]*Ready/);
    child = server.child;
    const match = await server.finished;
    return { origin: `http://127.0.0.1:${match?.[1]}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}
