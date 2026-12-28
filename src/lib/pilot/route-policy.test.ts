// @vitest-environment node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { CONSUMER_PAGES } from "@/domains/personas/consumer-pages";
import { proxy } from "../../proxy";
import { CANDIDATE_PAGES, classifyPilotRoute } from "./route-policy";

const BRAND_ASSET_PATHS = [
  "/icon.png",
  "/apple-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
] as const;

describe("candidate route policy", () => {
  it("admits only explicit venue inventory export GET", () => {
    expect(classifyPilotRoute("/api/pilot/stock/export", "GET")).toBe("candidate-api");
    for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) expect(classifyPilotRoute("/api/pilot/stock/export", method)).toBe("denied");
    for (const path of ["/api/pilot/stock/export/", "/api/pilot/stock/export.csv", "/api/pilot/stock/EXPORT", "/api/pilot/stock/export/other"]) expect(classifyPilotRoute(path, "GET")).toBe("denied");
  });
  it("admits only exact private receiving cost methods", () => {
    for (const [path, methods] of [["/api/pilot/receiving/cost-permission", ["GET"]], ["/api/pilot/receiving/cost-draft", ["GET", "POST"]]] as const) {
      for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) expect(classifyPilotRoute(path, method)).toBe(methods.some((allowed) => allowed === method) ? "candidate-api" : "denied");
      for (const variant of [path + "/", path + "/other", path.toUpperCase()]) expect(classifyPilotRoute(variant, "GET")).toBe("denied");
    }
  });
  it("admits only the fresh collector snapshot GET, with near matches and writers closed", () => {
    expect(classifyPilotRoute("/api/pilot/collection/export", "GET")).toBe("candidate-api");
    for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      expect(classifyPilotRoute("/api/pilot/collection/export", method)).toBe("denied");
    }
    for (const path of ["/api/pilot/collection/export/", "/api/pilot/collection/export.csv", "/api/pilot/collection/EXPORT", "/api/pilot/collection/export/secret"]) {
      expect(classifyPilotRoute(path, "GET")).toBe("denied");
    }
  });
  it.each(BRAND_ASSET_PATHS)("admits only read methods for reviewed brand asset %s", (pathname) => {
    for (const method of ["GET", "HEAD"]) {
      expect(classifyPilotRoute(pathname, method)).toBe("required-asset");
      const response = proxy(new NextRequest(`http://127.0.0.1:3120${pathname}`, { method }));
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
      expect(classifyPilotRoute(pathname, method)).toBe("denied");
      const response = proxy(new NextRequest(`http://127.0.0.1:3120${pathname}`, { method }));
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-next")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it.each(BRAND_ASSET_PATHS)("keeps near matches closed for brand asset %s", (pathname) => {
    const variants = [pathname + "/", pathname.toUpperCase(), pathname + ".backup", pathname.replace(/\.(?=[^.]+$)/, "%2E"), pathname.replace(/\//g, "%2F")];
    for (const variant of variants) {
      for (const method of ["GET", "HEAD"]) {
        expect(classifyPilotRoute(variant, method)).toBe("denied");
        const response = proxy(new NextRequest(`http://127.0.0.1:3120/${variant.replace(/^\//, "")}`, { method }));
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
    }
  });

  it.each(["/sw.js", "/offline.html"])("admits only exact reads of the offline file %s", (pathname) => {
    for (const method of ["GET", "HEAD"]) expect(classifyPilotRoute(pathname, method)).toBe("required-asset");
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) expect(classifyPilotRoute(pathname, method)).toBe("denied");
  });

  it.each([
    "/sw.js/", "/sw.js.map", "/SW.js", "/sw%2Ejs", "/sw", "/service-worker.js", "/pilot/sw.js",
    "/offline", "/offline/", "/offline.html/", "/offline.htm", "/Offline.html", "/pilot/offline.html",
  ])("keeps the near match %s of an offline file closed", (pathname) => {
    for (const method of ["GET", "HEAD"]) expect(classifyPilotRoute(pathname, method)).toBe("denied");
  });

  it.each([
    "/terroir-v3/fonts/unknown.woff2", "/terroir-v3/fonts/credentials.txt",
    "/terroir-v3/identity/mark.svg", "/terroir-v3/source-sha256.json",
    "/terroir-v3/", "/terroir-v3/fonts/", "/icon.svg/extra",
  ])("does not admit an imported-package subtree or unneeded file %s", (pathname) => {
    expect(classifyPilotRoute(pathname, "GET")).toBe("denied");
    expect(classifyPilotRoute(pathname, "HEAD")).toBe("denied");
  });

  it("keeps the retired look's addresses closed, and serves its fonts from the build", () => {
    const fontCss = readFileSync(resolve(process.cwd(), "src/app/fonts.css"), "utf8");
    const fontUrls = [...fontCss.matchAll(/url\("(\.\/fonts\/[^"]+)"\)/g)].map((match) => match[1]);
    expect(new Set(fontUrls).size).toBe(4);
    for (const url of fontUrls) expect(existsSync(resolve(process.cwd(), "src/app", url))).toBe(true);
    for (const pathname of ["/icon.svg", "/terroir-v3/fonts/geist-normal-latin.woff2", "/terroir-v3/NOTICE.md", "/pilot/design", "/pilot/design/ask", "/pilot/design/red-field"]) {
      expect(classifyPilotRoute(pathname, "GET")).toBe("denied");
    }
  });

  it.each([
    ["/pilot", "candidate-page"],
    ["/pilot/receiving", "candidate-page"],
    ["/pilot/cellar", "candidate-page"],
    ["/pilot/start", "candidate-page"],
    ["/pilot/service", "candidate-page"],
    ["/pilot/count", "candidate-page"],
    ["/pilot/collection", "candidate-page"],
    ["/pilot/discovery", "candidate-page"],
    ["/pilot/setup", "candidate-page"],
    ["/pilot/setup/venue", "candidate-page"],
    ["/pilot/team", "candidate-page"],
    ["/pilot/purchasing", "candidate-page"],
    ["/pilot/account", "candidate-page"],
    ["/api/pilot/collection", "candidate-api"],
    ["/api/pilot/collection/photo", "candidate-api"],
    ["/api/pilot/discovery", "candidate-api"],
    ["/api/pilot/workspaces", "candidate-api"],
    ["/api/pilot/stock", "candidate-api"],
    ["/api/pilot/pos", "candidate-api"],
    ["/api/pilot/receiving/history", "candidate-api"],
    ["/api/pilot/receiving/export", "candidate-api"],
    ["/api/health", "candidate-api"],
    ["/api/pilot/catalog", "candidate-api"],
    ["/api/pilot/receiving/lookup", "candidate-api"],
    ["/_next/static/chunks/app.js", "required-asset"],
    ["/_next/webpack-hmr", "required-asset"],
    ["/favicon.ico", "required-asset"],
    ["/icon.png", "required-asset"],
    ["/apple-icon.png", "required-asset"],
    ["/manifest.webmanifest", "required-asset"],
    ["/icons/icon-192.png", "required-asset"],
    ["/icons/icon-512.png", "required-asset"],
    ["/icons/icon-maskable-512.png", "required-asset"],
  ] as const)("allows registered path %s as %s", (pathname, expected) => {
    expect(classifyPilotRoute(pathname, "GET")).toBe(expected);
  });

  it.each([
    ["HEAD", "/pilot"],
    ["HEAD", "/pilot/receiving"],
    ["HEAD", "/pilot/tour"],
    ["HEAD", "/api/pilot/catalog"],
    ["POST", "/api/pilot/session"],
    ["DELETE", "/api/pilot/session"],
    ["GET", "/api/pilot/receiving/lookup"],
    ["POST", "/api/pilot/receiving"],
    ["POST", "/api/pilot/receiving/correction"],
    ["POST", "/api/pilot/service"],
    ["POST", "/api/pilot/count"],
    ["POST", "/api/pilot/pos"],
    ["POST", "/api/pilot/collection"],
    ["POST", "/api/pilot/collection/photo"],
    ["POST", "/api/pilot/discovery/advice"],
    ["POST", "/api/pilot/discovery/recheck"],
    ["POST", "/api/pilot/discovery/facts"],
    ["HEAD", "/pilot/collection"],
    ["HEAD", "/pilot/discovery"],
    ["HEAD", "/pilot/start"],
    ["HEAD", "/pilot/service"],
    ["HEAD", "/pilot/count"],
  ])("allows exact candidate method %s %s", (method, pathname) => {
    expect(classifyPilotRoute(pathname, method)).not.toBe("denied");
  });

  it.each(CONSUMER_PAGES)("admits the consumer page %s to reads only, by its exact address", (pathname) => {
    expect(existsSync(resolve(process.cwd(), `src/app${pathname}/page.tsx`))).toBe(true);
    for (const method of ["GET", "HEAD"]) expect(classifyPilotRoute(pathname, method)).toBe("candidate-page");
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) expect(classifyPilotRoute(pathname, method)).toBe("denied");
    for (const near of [`${pathname}/`, `${pathname}/other`, pathname.toUpperCase(), `${pathname}s`, pathname.replace("/pilot/", "/pilot%2F")]) expect(classifyPilotRoute(near, "GET")).toBe("denied");
  });

  it("opens every page under /pilot, and lists each one as a restaurant page or a consumer page", () => {
    const restaurant = ["", "/account", "/cellar", "/collection", "/count", "/discovery", "/purchasing", "/receiving", "/service", "/setup", "/setup/venue", "/start", "/team", "/today", "/tour"].map((page) => `/pilot${page}`);
    const files = readdirSync(resolve(process.cwd(), "src/app/pilot"), { recursive: true, encoding: "utf8" })
      .filter((file) => /(^|\/)page\.tsx$/u.test(file)).map((file) => join("/pilot", dirname(file)));
    expect(files.sort()).toEqual([...restaurant, ...CONSUMER_PAGES].sort());
    expect(files.filter((page) => classifyPilotRoute(page, "GET") !== "candidate-page")).toEqual([]);
    expect([...CANDIDATE_PAGES].sort()).toEqual(files);
  });

  it("admits the root entrance as a document read only", () => {
    expect(classifyPilotRoute("/", "GET")).toBe("candidate-page");
    for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) expect(classifyPilotRoute("/", method)).toBe("denied");
    for (const path of ["//", "/index", "/%2F", "/page"]) expect(classifyPilotRoute(path, "GET")).toBe("denied");
  });

  it.each([
    "/pilot/cellars",
    // The live cellar is one page, not a subtree.
    "/pilot/cellar/",
    "/pilot/cellar/bins",
    "/pilot/",
    // Registering /pilot/receiving admits that one page, not a subtree.
    "/pilot/receiving/",
    "/pilot/receiving/confirm",
    "/pilot/receiving%2Fconfirm",
    "/pilot/design/",
    "/pilot/design/cellar",
    "/pilot/design%2Fcellar",
    "/pilot/service/",
    "/pilot/service/actions",
    "/pilot/count/",
    "/pilot/count/session",
    "/pilot/collection/",
    "/pilot/discovery/",
    "/api/pilot/collection/",
    "/api/pilot/collection/photo/",
    "/api/pilot/discovery/",
    "/api/pilot/discovery/advice",
    "/api/pilot/discovery/recheck",
    "/api/pilot/discovery/facts",
    "/pilot/start/",
    "/api/pilot/workspaces/",
    "/api/pilot/stock/",
    "/api/pilot/service",
    "/api/pilot/service/",
    "/api/pilot/count",
    "/api/pilot/count/session",
    "/api/pilot/pos/",
    "/api/pilot/pos/connect",
    "/api/pilot/receiving",
    "/api/pilot/receiving/",
    "/api/pilot/receiving/lookup/",
    "/api/pilot/receiving/commit",
    "/api/pilot/receiving/correction",
    "/api/pilot/receiving/history/",
    "/api/pilot/receiving/export/",
    "/api/pilot%2Freceiving%2Flookup",
    "/pilot%2Fcellar",
    "/Pilot",
    "/api/pilot",
    "/api/pilot/",
    "/api/pilot/catalog/",
    "/api/pilot/session/",
    "/api/pilot%2Fcatalog",
    "/api/health/",
    "/api/inventory/save-scan",
    "/api/cellar",
    "/api/search",
    "/api/dev-login",
    "/api/dev-login/",
    "/api%2Fhealth",
    "/auth/callback",
    "/auth/confirm",
    "/auth/reset-password",
    "/auth/signout",
    "/invite/token",
    "/cellar",
    "/search",
    "/_next/staticish/app.js",
    "/_next/image",
    "/_next/image?url=%2Fapi%2Fdev-login&w=64&q=75",
    "/icons/unregistered.png",
    "/arbitrary.css",
    "/monitoring",
    "/monitoring/envelope",
  ])("denies unregistered or legacy path %s", (pathname) => {
    expect(classifyPilotRoute(pathname, "GET")).toBe("denied");
  });

  it.each([
    ["POST", "/pilot"],
    ["POST", "/api/health"],
    ["OPTIONS", "/api/health"],
    ["PUT", "/pilot"],
    ["POST", "/api/pilot/catalog"],
    ["GET", "/api/pilot/session"],
    ["HEAD", "/api/pilot/session"],
    ["PUT", "/api/pilot/session"],
    ["POST", "/pilot/receiving"],
    ["PUT", "/pilot/receiving"],
    ["POST", "/pilot/tour"],
    ["PUT", "/pilot/tour"],
    ["HEAD", "/api/pilot/receiving/lookup"],
    ["POST", "/api/pilot/receiving/lookup"],
    ["GET", "/api/pilot/receiving"],
    ["HEAD", "/api/pilot/receiving"],
    ["DELETE", "/api/pilot/receiving"],
    ["GET", "/api/pilot/receiving/correction"],
    ["HEAD", "/api/pilot/receiving/correction"],
    ["DELETE", "/api/pilot/receiving/correction"],
    ["POST", "/api/pilot/receiving/history"],
    ["HEAD", "/api/pilot/receiving/history"],
    ["POST", "/api/pilot/receiving/export"],
    ["HEAD", "/api/pilot/receiving/export"],
    ["HEAD", "/api/pilot/workspaces"],
    ["POST", "/api/pilot/workspaces"],
    ["HEAD", "/api/pilot/stock"],
    ["POST", "/api/pilot/stock"],
    ["GET", "/api/pilot/service"],
    ["HEAD", "/api/pilot/service"],
    ["DELETE", "/api/pilot/service"],
    ["GET", "/api/pilot/count"],
    ["HEAD", "/api/pilot/count"],
    ["DELETE", "/api/pilot/count"],
    ["HEAD", "/api/pilot/collection"],
    ["DELETE", "/api/pilot/collection"],
    ["HEAD", "/api/pilot/collection/photo"],
    ["DELETE", "/api/pilot/collection/photo"],
    ["HEAD", "/api/pilot/discovery"],
    ["POST", "/api/pilot/discovery"],
    ["HEAD", "/api/pilot/discovery/advice"],
    ["DELETE", "/api/pilot/discovery/advice"],
    ["HEAD", "/api/pilot/discovery/recheck"],
    ["DELETE", "/api/pilot/discovery/recheck"],
    ["HEAD", "/api/pilot/discovery/facts"],
    ["DELETE", "/api/pilot/discovery/facts"],
  ])("denies %s to read-only candidate path %s", (method, pathname) => {
    expect(classifyPilotRoute(pathname, method)).toBe("denied");
  });
});

describe("synthetic POS import exact route",()=>{
 it("admits the dedicated catalog GET and import POST with other methods closed",()=>{
  expect(classifyPilotRoute("/api/pilot/pos/import","POST")).toBe("candidate-api");
  expect(classifyPilotRoute("/api/pilot/pos/import","GET")).toBe("candidate-api");
  for(const method of ["HEAD","PUT","PATCH","DELETE","OPTIONS"])expect(classifyPilotRoute("/api/pilot/pos/import",method)).toBe("denied");
  for(const path of ["/api/pilot/pos/import/","/api/pilot/pos/IMPORT","/api/pilot/pos/import.csv","/api/pilot/pos/import/secret"])expect(classifyPilotRoute(path,"POST")).toBe("denied");
 });
});

it("admits only the exact physical bottle history GET", () => {
  expect(classifyPilotRoute("/api/pilot/physical/history", "GET")).toBe("candidate-api");
  for (const method of ["HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]) expect(classifyPilotRoute("/api/pilot/physical/history", method)).toBe("denied");
  for (const path of ["/api/pilot/physical/history/", "/api/pilot/physical/history/export", "/api/pilot/physical/HISTORY"]) expect(classifyPilotRoute(path, "GET")).toBe("denied");
});

it("admits only the exact historical bottle catalog GET", () => {
  const path = "/api/pilot/physical/history/bottles";
  expect(classifyPilotRoute(path, "GET")).toBe("candidate-api");
  for (const method of ["HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]) expect(classifyPilotRoute(path, method)).toBe("denied");
  for (const variant of [path + "/", path + "/export", path.toUpperCase(), path + ".csv"]) expect(classifyPilotRoute(variant, "GET")).toBe("denied");
});


describe("exact POS mappings route", () => {
 it("admits GET/POST and refuses methods and near matches", () => {
  for(const method of ["GET","POST"]) expect(classifyPilotRoute("/api/pilot/pos/mappings",method)).toBe("candidate-api");
  for(const method of ["HEAD","PUT","PATCH","DELETE"]) expect(classifyPilotRoute("/api/pilot/pos/mappings",method)).toBe("denied");
  for(const path of ["/api/pilot/pos/mappings/","/api/pilot/pos/mappings/export","/api/pilot/pos/mapping"]) expect(classifyPilotRoute(path,"GET")).toBe("denied");
 });
});

it("admits only exact venue places methods",()=>{
 for(const method of ["GET","POST"])expect(classifyPilotRoute("/api/pilot/places",method)).toBe("candidate-api");
 for(const method of ["HEAD","PUT","PATCH","DELETE","OPTIONS"])expect(classifyPilotRoute("/api/pilot/places",method)).toBe("denied");
 for(const path of ["/api/pilot/places/","/api/pilot/places/export","/api/pilot/place","/api/pilot/PLACES"])expect(classifyPilotRoute(path,"GET")).toBe("denied");
});

it("admits exact lowercase agent conversation prefix with case-insensitive UUID hex only", () => {
  const lowerUuid = "5a000000-0000-4000-8000-0000000000ab";
  const upperUuid = "5A000000-0000-4000-8000-0000000000AB";
  for (const uuid of [lowerUuid, upperUuid]) {
    for (const method of ["GET", "DELETE"]) expect(classifyPilotRoute(`/api/pilot/agent/conversations/${uuid}`, method)).toBe("candidate-api");
    for (const method of ["HEAD", "POST", "PUT", "PATCH", "OPTIONS"]) expect(classifyPilotRoute(`/api/pilot/agent/conversations/${uuid}`, method)).toBe("denied");
  }
  for (const path of [`/API/pilot/agent/conversations/${lowerUuid}`, `/api/pilot/agent/CONVERSATIONS/${lowerUuid}`, `/api/pilot/agent/conversations/${lowerUuid}/`]) {
    for (const method of ["GET", "DELETE"]) expect(classifyPilotRoute(path, method)).toBe("denied");
  }
});

it("admits only the exact restaurant setup and team methods", () => {
  const routes: Record<string, string[]> = {
    "/api/pilot/setup": ["GET", "POST"], "/api/pilot/setup/venues": ["POST"], "/api/pilot/setup/wines": ["POST"],
    "/api/pilot/setup/cellar-import": ["POST"],
    "/api/pilot/setup/venue-settings": ["GET", "POST"],
    "/api/pilot/team": ["GET", "POST"], "/api/pilot/team/revoke": ["POST"],
  };
  for (const [path, allowed] of Object.entries(routes)) {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      expect(classifyPilotRoute(path, method)).toBe(allowed.includes(method) ? "candidate-api" : "denied");
    }
    for (const variant of [path + "/", path.toUpperCase(), path + "/export"]) expect(classifyPilotRoute(variant, "POST")).toBe("denied");
  }
  for (const page of ["/pilot/setup", "/pilot/setup/venue", "/pilot/team", "/pilot/purchasing"]) {
    expect(classifyPilotRoute(page, "POST")).toBe("denied");
    expect(classifyPilotRoute(page + "/", "GET")).toBe("denied");
  }
});

it("admits one method on each exact purchasing, brief, open-age, chat list, losses, operation lookup and delivery match path", () => {
  const routes = {
    "/api/pilot/purchasing": "GET", "/api/pilot/brief": "GET", "/api/pilot/stock/open-age": "GET",
    "/api/pilot/agent/conversations": "GET", "/api/pilot/receiving/match": "POST", "/api/pilot/service/losses": "GET",
    "/api/pilot/stock/operation": "GET",
  };
  for (const [path, allowed] of Object.entries(routes)) {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      expect(classifyPilotRoute(path, method), `${method} ${path}`).toBe(method === allowed ? "candidate-api" : "denied");
    }
    for (const variant of [path + "/", path.toUpperCase(), path + "/export", path + ".csv"]) expect(classifyPilotRoute(variant, allowed), variant).toBe("denied");
  }
});

it.each([
  "age", "bottles", "clubs", "feed", "inbox", "label", "learn", "market", "media", "people", "producers", "reviews",
  "safety", "storage", "story", "wines",
])("admits only GET and POST on the one consumer route of %s", (name) => {
  const path = `/api/pilot/${name}`;
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    expect(classifyPilotRoute(path, method), `${method} ${path}`).toBe(["GET", "POST"].includes(method) ? "candidate-api" : "denied");
  }
  for (const variant of [path + "/", path.toUpperCase(), path + "/export", path + ".json", path + "s"]) {
    for (const method of ["GET", "POST"]) expect(classifyPilotRoute(variant, method), `${method} ${variant}`).toBe("denied");
  }
});

it("admits only the exact account page, account read and password change", () => {
  for (const [path, allowed] of [["/api/pilot/account", "GET"], ["/api/pilot/account/password", "POST"]]) {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      expect(classifyPilotRoute(path, method), `${method} ${path}`).toBe(method === allowed ? "candidate-api" : "denied");
    }
    for (const variant of [path + "/", path.toUpperCase(), path + "/export"]) expect(classifyPilotRoute(variant, allowed), variant).toBe("denied");
  }
  expect(classifyPilotRoute("/pilot/account", "HEAD")).toBe("candidate-page");
  for (const method of ["POST", "PUT", "DELETE"]) expect(classifyPilotRoute("/pilot/account", method)).toBe("denied");
  for (const path of ["/pilot/account/", "/pilot/account/password", "/PILOT/account"]) expect(classifyPilotRoute(path, "GET"), path).toBe("denied");
});
