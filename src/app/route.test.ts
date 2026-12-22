import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));

import { GET } from "./route";

const session = (result: unknown) => mocks.createClient.mockResolvedValue({ auth: { getUser: async () => result } });

async function expectRedirect(to: string) {
  const response = await GET();
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe(to);
  expect(response.headers.get("cache-control")).toBe("no-store");
}

describe("root entrance", () => {
  beforeEach(() => { mocks.createClient.mockReset(); });

  it("sends a signed-in person to their workspace", async () => {
    session({ data: { user: { id: "u" } }, error: null });
    await expectRedirect("/pilot");
  });

  it.each([
    ["signed out", { data: { user: null }, error: null }],
    ["a refused session", { data: { user: { id: "u" } }, error: new Error("expired") }],
  ])("sends %s to sign-in", async (_name, result) => {
    session(result);
    await expectRedirect("/login");
  });

  it("sends a failed session read to sign-in", async () => {
    mocks.createClient.mockRejectedValue(new Error("offline"));
    await expectRedirect("/login");
  });

  it("stays a Route Handler, so refreshed session cookies reach the browser", () => {
    expect(existsSync("src/app/page.tsx")).toBe(false);
  });
});
