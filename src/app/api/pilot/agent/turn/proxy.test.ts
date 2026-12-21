// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { getAppOrigin } from "@/lib/auth/redirects";
import { proxy } from "@/proxy";

describe("proxy policy for POST /api/pilot/agent/turn", () => {
  const origin = getAppOrigin();
  const makeRequest = (method: string, reqOrigin?: string, cookie?: string) =>
    new NextRequest(`${origin}/api/pilot/agent/turn`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(reqOrigin ? { Origin: reqOrigin } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify({ message: "What is in stock?" }) } : {}),
    });

  it("forwards same-origin POST to the handler", () => {
    const response = proxy(makeRequest("POST", origin, "sb-127-auth-token=synthetic-session"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("rejects cross-origin POST with 403", () => {
    const response = proxy(makeRequest("POST", "https://evil.example"));
    expect(response.status).toBe(403);
    expect(response.headers.get("x-middleware-next")).toBeNull();
  });

  it.each(["GET", "HEAD", "PUT", "PATCH", "DELETE"])("denies %s with 404", (method) => {
    const response = proxy(makeRequest(method, origin));
    expect(response.status).toBe(404);
    expect(response.headers.get("x-middleware-next")).toBeNull();
  });
});
