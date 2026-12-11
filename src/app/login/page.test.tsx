import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import LoginPage from "./page";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";

async function render(searchParams: Record<string, string | undefined> = {}) {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("DEV_BYPASS_EMAIL", "");
  return renderToStaticMarkup(
    await LoginPage({ searchParams: Promise.resolve(searchParams) }),
  );
}

describe("candidate password sign-in", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("opens the admitted password flow by default without offering blocked account flows", async () => {
    const html = await render();
    expect(html).toContain("Sign in with password");
    expect(html).toContain('name="password"');
    expect(html).not.toMatch(/Send magic link|Create an account|Forgot password|Sign up|\$ACTION_/);
    expect(classifyPilotRoute("/login", "GET")).toBe("candidate-page");
    expect(classifyPilotRoute("/api/pilot/session", "POST")).toBe("candidate-api");
    for (const path of ["/login", "/auth/callback", "/auth/confirm", "/auth/reset-password", "/api/dev-login"]) {
      expect(classifyPilotRoute(path, "POST")).toBe("denied");
    }
  });

  it("renders an accessible password sign-in form", async () => {
    const html = await render({ mode: "password" });
    expect(html).toContain("autoComplete=\"current-password\"");
    expect(html).not.toContain("Sign in with a magic link");
    expect(html).toContain('action="/login"');
    expect(html).toContain('method="post"');
    expect(html).toContain('minLength="6"');
    expect(html).toContain('maxLength="256"');
    expect(html).not.toContain('$ACTION_');
  });

  it.each([{ mode: "signup" }, { mode: "magic" }, { forgot: "1" }, { sent: "1" }, { signup: "1" }, { reset: "1" }, { reset_done: "1" }])("keeps unsupported query choices on admitted sign-in: %j", async (query) => {
    const html = await render(query);
    expect(html).toContain("Sign in with password");
    expect(html).toContain('autoComplete="current-password"');
    expect(html).not.toMatch(/Confirm password|Create account|Check your inbox|reset link|magic link|\$ACTION_/);
  });

  it.each(["__proto__", "constructor", "toString"])("renders safely for an unknown error query: %s", async (error) => {
    const html = await render({ error });
    expect(html).toContain("Sign in with password");
    expect(html).not.toContain('role="alert"');
  });
});
