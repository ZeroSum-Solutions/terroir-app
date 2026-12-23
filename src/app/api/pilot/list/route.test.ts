// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ listGet: vi.fn(), listPost: vi.fn(), pricesGet: vi.fn(), pricesPost: vi.fn(), marginsGet: vi.fn() }));
vi.mock("./list-http", () => http);
import * as margins from "./margins/route";
import * as prices from "./prices/route";
import * as list from "./route";

/** What each handler does is tested in list-http.test.ts; this pins which one answers which method. */
describe("the wine list routes", () => {
  it.each([
    ["the list", list, { GET: "listGet", POST: "listPost" }],
    ["prices", prices, { GET: "pricesGet", POST: "pricesPost" }],
    ["margins", margins, { GET: "marginsGet" }],
  ] as [string, Record<string, (request: Request) => Promise<Response>>, Record<string, keyof typeof http>][])("gives each method of %s to its own handler, and answers no other", async (_name, route, expected) => {
    expect(Object.keys(route).sort()).toEqual(Object.keys(expected).sort());
    for (const [method, handler] of Object.entries(expected)) {
      const request = new Request("http://localhost/api/pilot/list"), answer = new Response(null);
      http[handler].mockResolvedValueOnce(answer);
      expect(await route[method](request)).toBe(answer);
      expect(http[handler]).toHaveBeenCalledExactlyOnceWith(request);
    }
  });
});
