import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import Home from "./page";

const session = (result: unknown) => mocks.createClient.mockResolvedValue({ auth: { getUser: async () => result } });

describe("root entrance", () => {
  beforeEach(() => { mocks.createClient.mockReset(); });

  it("sends a signed-in person to their workspace", async () => {
    session({ data: { user: { id: "u" } }, error: null });
    await expect(Home()).rejects.toThrow("redirect:/pilot");
  });

  it.each([
    ["signed out", { data: { user: null }, error: null }],
    ["a refused session", { data: { user: { id: "u" } }, error: new Error("expired") }],
  ])("sends %s to sign-in", async (_name, result) => {
    session(result);
    await expect(Home()).rejects.toThrow("redirect:/login");
  });

  it("sends a failed session read to sign-in", async () => {
    mocks.createClient.mockRejectedValue(new Error("offline"));
    await expect(Home()).rejects.toThrow("redirect:/login");
  });
});
