// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "@/proxy";

/**
 * The handler is wired (scripted model, read tools, server-built context), but
 * the candidate proxy does not register this route, so it still answers 404
 * before any handler runs, signed in or not. Enabling it is a separate change
 * after the Lens work lands: add the route to `src/lib/pilot/route-policy.ts`
 * and replace this expectation with the candidate-API rules (same origin for
 * POST, then the handler: 401 signed out).
 */
describe("proxy containment for POST /api/pilot/agent/turn", () => {
  const request = (cookie?: string) => new NextRequest("http://127.0.0.1:3140/api/pilot/agent/turn", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:3140", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify({ message: "Receive six bottles." }),
  });

  it.each([
    ["a signed-out caller", undefined],
    ["a signed-in caller", "sb-127-auth-token=synthetic-session"],
  ])("answers 404 to %s while the route is not registered", async (_label, cookie) => {
    const response = proxy(request(cookie));
    expect(response.status).toBe(404);
    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(await response.text()).toBe("Not found.");
  });
});
