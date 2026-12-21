// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { getAppOrigin } from "@/lib/auth/redirects";
import { proxy } from "@/proxy";

describe("proxy policy for /api/pilot/agent/conversations/[id]", () => {
  const ID = "5a000000-0000-8000-8000-000000000001";
  const origin = getAppOrigin();
  const makeRequest = (path: string, method: string, reqOrigin?: string) =>
    new NextRequest(`${origin}${path}`, {
      method,
      headers: reqOrigin ? { Origin: reqOrigin } : {},
    });

  it("forwards GET and same-origin DELETE for a valid UUID conversation id", () => {
    const getRes = proxy(makeRequest(`/api/pilot/agent/conversations/${ID}`, "GET"));
    expect(getRes.headers.get("x-middleware-next")).toBe("1");

    const delRes = proxy(makeRequest(`/api/pilot/agent/conversations/${ID}`, "DELETE", origin));
    expect(delRes.headers.get("x-middleware-next")).toBe("1");
  });

  it("rejects cross-origin DELETE with 403", () => {
    const res = proxy(makeRequest(`/api/pilot/agent/conversations/${ID}`, "DELETE", "https://evil.example"));
    expect(res.status).toBe(403);
    expect(res.headers.get("x-middleware-next")).toBeNull();
  });

  it.each([
    [`/api/pilot/agent/conversations/${ID}`, "POST"],
    [`/api/pilot/agent/conversations/${ID}`, "PUT"],
    [`/api/pilot/agent/conversations/${ID}`, "HEAD"],
    ["/api/pilot/agent/conversations/not-a-uuid", "GET"],
    [`/api/pilot/agent/conversations/${ID}/extra`, "GET"],
  ])("denies %s %s with 404", (path, method) => {
    const res = proxy(makeRequest(path, method, origin));
    expect(res.status).toBe(404);
    expect(res.headers.get("x-middleware-next")).toBeNull();
  });
});
