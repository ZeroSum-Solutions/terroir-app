// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { STANDALONE_PALETTE } from "@/lib/theme/theme-colors";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const worker = read("public/sw.js");
const page = read("public/offline.html");
const ORIGIN = "https://terroir.test";

type Handler = (event: Record<string, unknown>) => void;
type Ask = { url: string; method?: string; mode?: string; destination?: string };

/** Runs the shipped worker file against an in-memory Cache Storage. */
function startWorker(network: (url: string) => Promise<Response>, source = worker) {
  const stores = new Map<string, Map<string, Response>>();
  const handlers = new Map<string, Handler>();
  const fetch = vi.fn((input: string | Ask, _init?: RequestInit) => network(new URL(typeof input === "string" ? input : input.url, ORIGIN).href));
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return { put: async (key: string, value: Response) => void store.set(key, value), match: async (key: string) => store.get(key)?.clone() };
    },
  };
  const self = { addEventListener: (type: string, handler: Handler) => handlers.set(type, handler), skipWaiting: vi.fn(async () => {}), clients: { claim: vi.fn(async () => {}) }, registration: { unregister: vi.fn(async () => true) }, location: { origin: ORIGIN } };
  runInNewContext(source, { self, caches, fetch, URL, Response, Error });
  const lifecycle = async (type: "install" | "activate") => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ waitUntil: (work: Promise<unknown>) => { done = work; } });
    await done;
  };
  /** The worker's answer, or null when it leaves the request to the browser. */
  const ask = async (request: Ask): Promise<Response | null> => {
    let answer: Promise<Response> | null = null;
    handlers.get("fetch")!({ request: { method: "GET", mode: "navigate", destination: "document", ...request, url: ORIGIN + request.url }, respondWith: (value: Promise<Response>) => { answer = value; } });
    return answer;
  };
  const stored = () => [...stores].flatMap(([name, store]) => [...store.keys()].map((key) => `${name} ${key}`));
  return { ask, caches, fetch, lifecycle, self, stored };
}
const cacheName = /CACHE_NAME = "([^"]+)"/.exec(worker)![1];
const online = async (url: string) => new Response(url.endsWith("/offline.html") ? page : `private ${url}`);

describe("offline page worker", () => {
  it("stores only the offline page, fetched without cookies, and names its cache after the page", async () => {
    const app = startWorker(online);
    await app.lifecycle("install");
    expect(app.stored()).toEqual([`${cacheName} /offline.html`]);
    expect(app.fetch.mock.calls).toEqual([["/offline.html", { cache: "reload", credentials: "omit" }]]);
    expect(cacheName).toBe(`terroir-offline-${createHash("sha256").update(page).digest("hex").slice(0, 12)}`);
  });

  it("does not install when the page is missing", async () => {
    const app = startWorker(async () => new Response("Not found.", { status: 404 }));
    await expect(app.lifecycle("install")).rejects.toThrow();
    expect(app.stored()).toEqual([]);
    expect(app.self.skipWaiting).not.toHaveBeenCalled();
  });

  it("deletes only its own older caches when it takes over", async () => {
    const app = startWorker(online);
    for (const name of ["terroir-offline-old", "another-feature"]) await (await app.caches.open(name)).put("/kept", new Response("old"));
    await app.lifecycle("install");
    await app.lifecycle("activate");
    expect(app.stored()).toEqual(["another-feature /kept", `${cacheName} /offline.html`]);
    expect(app.self.clients.claim).toHaveBeenCalledOnce();
  });

  it("still takes over when an older cache can't be deleted", async () => {
    const app = startWorker(online);
    await app.caches.open("terroir-offline-old");
    app.caches.delete = async () => { throw new Error("storage"); };
    await app.lifecycle("activate").catch(() => undefined);
    expect(app.self.clients.claim).toHaveBeenCalledOnce();
  });

  it("documents a removal worker that clears its caches and always unregisters", async () => {
    const removal = [...worker.matchAll(/^ \* {3}(.*)$/gm)].map(line => line[1]).join("\n");
    const app = startWorker(online, removal);
    for (const name of [cacheName, "another-feature"]) await (await app.caches.open(name)).put("/kept", new Response("old"));
    await app.lifecycle("activate");
    expect(app.stored()).toEqual(["another-feature /kept"]);
    expect(app.self.registration.unregister).toHaveBeenCalledOnce();
    await app.caches.open(cacheName);
    app.caches.delete = async () => { throw new Error("storage"); };
    await app.lifecycle("activate").catch(() => undefined);
    expect(app.self.registration.unregister).toHaveBeenCalledTimes(2);
  });

  it("answers a page that can't be reached with the offline page", async () => {
    let connected = true;
    const app = startWorker(async (url) => { if (!connected) throw new TypeError("Failed to fetch"); return online(url); });
    await app.lifecycle("install");
    connected = false;
    for (const url of ["/", "/login", "/pilot/service?venueId=1"]) expect(await (await app.ask({ url }))!.text()).toBe(page);
  });

  it("passes every server answer through unchanged, errors and redirects included", async () => {
    for (const status of [200, 307, 404, 500]) {
      const answer = new Response(null, { status });
      const app = startWorker(async () => answer);
      expect(await app.ask({ url: "/pilot" })).toBe(answer);
    }
  });

  it.each([
    ["an API read", { url: "/api/pilot/stock", mode: "cors", destination: "" }],
    ["an API address opened as a page", { url: "/api/pilot/stock/export" }],
    ["an API address in capitals", { url: "/API/pilot/stock" }],
    ["an API write", { url: "/api/pilot/count", method: "POST", mode: "cors", destination: "" }],
    ["a router fetch", { url: "/pilot/service?_rsc=1", mode: "cors", destination: "" }],
    ["a script", { url: "/_next/static/chunks/app.js", mode: "no-cors", destination: "script" }],
    ["a photo", { url: "/api/pilot/collection/photo", mode: "no-cors", destination: "image" }],
    ["a framed page", { url: "/pilot", destination: "iframe" }],
    ["a posted form", { url: "/login", method: "POST" }],
    ["sign-out", { url: "/api/pilot/session", method: "DELETE", mode: "cors", destination: "" }],
  ] satisfies [string, Ask][])("leaves %s to the browser", async (_name, request) => {
    const app = startWorker(async () => { throw new TypeError("Failed to fetch"); });
    expect(await app.ask(request)).toBeNull();
    expect(app.fetch).not.toHaveBeenCalled();
  });

  it("leaves nothing private in Cache Storage after a signed-in visit and sign-out", async () => {
    const app = startWorker(online);
    await app.lifecycle("install");
    await app.lifecycle("activate");
    await app.ask({ url: "/pilot/collection?tenantId=1" });
    await app.ask({ url: "/api/pilot/collection?tenantId=1", mode: "cors", destination: "" });
    await app.ask({ url: "/api/pilot/session", method: "DELETE", mode: "cors", destination: "" });
    await app.ask({ url: "/login" });
    expect(app.stored()).toEqual([`${cacheName} /offline.html`]);
  });
});

describe("offline page", () => {
  it("needs nothing else to show and offers to try the same address again", () => {
    expect(page).not.toMatch(/<(script|img|link|svg|iframe)\b|url\(|src=/i);
    expect(page).toContain('<a href="">Try again</a>');
  });
  it("uses the shared standalone colours in both themes", () => {
    const vars = (p: typeof STANDALONE_PALETTE.light) => `--c:${p.canvas};--s:${p.surface};--i:${p.ink};--g:${p.grey};--r:${p.rule};--p:${p.primary};--pi:${p.primaryInk};--f:${p.focus}`;
    expect(page).toContain(`:root{${vars(STANDALONE_PALETTE.light)};color-scheme:light}`);
    expect(page).toContain(`:root{${vars(STANDALONE_PALETTE.dark)};color-scheme:dark}`);
  });
});
