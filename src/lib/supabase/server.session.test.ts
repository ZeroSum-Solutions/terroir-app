// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  set: vi.fn(),
  getAll: vi.fn(),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: mocks.createServerClient }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: mocks.set, getAll: mocks.getAll }) }));
vi.mock("./config", () => ({ requireSupabasePublicConfig: () => ({
  url: "http://127.0.0.1:58521", publishableKey: "synthetic-public-key",
  cookieName: "sb-five-plays-auth-token",
}) }));
import { createVerifiedSessionClient } from "./server";

describe("verified sign-in cookie transaction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAll.mockReturnValue([{ name: "foreign-auth-token", value: "original" }]);
    mocks.createServerClient.mockReturnValue({ auth: {} });
  });

  it("keeps SDK session chunks and deletions private until verified, then persists exact names", async () => {
    const session = await createVerifiedSessionClient();
    const options = mocks.createServerClient.mock.calls[0][2];
    const chunks = [
      { name: "sb-five-plays-auth-token.0", value: "new-0", options: { path: "/" } },
      { name: "sb-five-plays-auth-token.1", value: "new-1", options: { path: "/" } },
      { name: "sb-five-plays-auth-token.2", value: "", options: { path: "/", maxAge: 0 } },
    ];
    options.cookies.setAll(chunks);
    expect(mocks.set).not.toHaveBeenCalled();
    expect(options.cookies.getAll().map((item: { name: string }) => item.name)).toEqual([
      "foreign-auth-token", ...chunks.map((item) => item.name),
    ]);
    session.persistSessionCookies();
    expect(mocks.set.mock.calls).toEqual(chunks.map(({ name, value, options }) => [name, value, options]));
    session.persistSessionCookies();
    expect(mocks.set).toHaveBeenCalledTimes(3);
  });

  it("does not write queued SDK cookies when verification is abandoned", async () => {
    await createVerifiedSessionClient();
    mocks.createServerClient.mock.calls[0][2].cookies.setAll([
      { name: "sb-five-plays-auth-token", value: "unverified", options: { path: "/" } },
    ]);
    expect(mocks.set).not.toHaveBeenCalled();
  });
});
