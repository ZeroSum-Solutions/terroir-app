// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "@/proxy";

/** What the browser sends when public/sw.js passes a page open on to the server. */
const THROUGH_WORKER = { "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "navigate" };
const ask = (pathname: string, headers: Record<string, string>, method = "GET") =>
  proxy(new NextRequest(`http://127.0.0.1:3100${pathname}`, { method, headers }));

describe("wrong addresses opened while the offline worker is on", () => {
  it("shows the same branded page, with its way home, as without the worker", async () => {
    const response = ask("/cellar", THROUGH_WORKER);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const body = await response.text();
    expect(body).toContain('href="/"');
    expect(body).toBe(await ask("/cellar", { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate" }).text());
  });

  it.each([
    ["an API address", "/api/cellar", THROUGH_WORKER, "GET"],
    ["a build file", "/_next/image", THROUGH_WORKER, "GET"],
    ["a posted form", "/cellar", THROUGH_WORKER, "POST"],
    ["a router fetch", "/cellar", { ...THROUGH_WORKER, RSC: "1" }, "GET"],
    ["a script's fetch", "/cellar", { "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors" }, "GET"],
    ["a framed page", "/cellar", { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Mode": "navigate" }, "GET"],
  ] as const)("keeps the plain denial for %s", async (_name, pathname, headers, method) => {
    const response = ask(pathname, headers, method);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found.");
  });
});
