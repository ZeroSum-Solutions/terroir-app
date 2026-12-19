// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "@/proxy";

/**
 * Like the turn route, the conversation route is wired but not registered in
 * the candidate proxy, so it answers 404 before any handler runs, signed in or
 * not. Registering it belongs with the turn route (`src/lib/pilot/route-policy.ts`).
 */
describe("proxy containment for /api/pilot/agent/conversations/[id]", () => {
  const ID = "5a000000-0000-8000-8000-000000000001";
  const request = (method: string, cookie?: string) => new NextRequest(`http://127.0.0.1:3140/api/pilot/agent/conversations/${ID}`, {
    method, headers: { Origin: "http://127.0.0.1:3140", ...(cookie ? { Cookie: cookie } : {}) },
  });

  it.each([
    ["GET", undefined], ["GET", "sb-127-auth-token=synthetic-session"],
    ["DELETE", undefined], ["DELETE", "sb-127-auth-token=synthetic-session"],
  ])("answers 404 to %s while the route is not registered (cookie: %s)", async (method, cookie) => {
    const response = proxy(request(method, cookie));
    expect(response.status).toBe(404);
    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(await response.text()).toBe("Not found.");
  });
});
