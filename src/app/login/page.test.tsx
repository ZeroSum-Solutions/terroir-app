import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { membersMayJoin } from "@/lib/pilot/members-open";
import { JoinLink } from "./join-link";
import LoginPage from "./page";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";

vi.mock("@/lib/pilot/members-open", () => ({ membersMayJoin: vi.fn(() => new Promise(() => {})) }));
// Vitest imports a photo as a plain path, so next/image has no size to read.
vi.mock("next/image", () => ({ default: ({ src, alt }: { src: string; alt: string }) => (
  // eslint-disable-next-line @next/next/no-img-element
  <img src={src} alt={alt} />
) }));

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
    expect(html).toContain("Sign in to Terroir");
    expect(html).toContain('name="password"');
    expect(html).not.toMatch(/Send magic link|Create an account|Forgot password|Sign up|\$ACTION_/);
    expect(classifyPilotRoute("/login", "GET")).toBe("candidate-page");
    expect(classifyPilotRoute("/api/pilot/session", "POST")).toBe("candidate-api");
    for (const path of ["/login", "/auth/callback", "/auth/confirm", "/auth/reset-password", "/api/dev-login"]) {
      expect(classifyPilotRoute(path, "POST")).toBe("denied");
    }
  });

  it("offers to join only where the server lets people join, and shows the form before it knows", async () => {
    // The question never gets an answer here, and the form is there all the same.
    expect(await render()).toMatch(/name="password"(?![\s\S]*people\/join)/u);
    const link = async () => { const shown = await JoinLink(); return shown && renderToStaticMarkup(shown); };
    vi.mocked(membersMayJoin).mockResolvedValueOnce(true);
    expect(await link()).toMatch(/New here\? <a [^>]*href="\/pilot\/people\/join">Join Terroir<\/a>/u);
    expect(classifyPilotRoute("/pilot/people/join", "GET")).toBe("candidate-page");
    vi.mocked(membersMayJoin).mockResolvedValueOnce(true);
    const whole = await new Response((await prerender(await LoginPage({ searchParams: Promise.resolve({}) }))).prelude).text();
    expect(whole).toMatch(/name="password"[\s\S]*href="\/pilot\/people\/join"/u);
    vi.mocked(membersMayJoin).mockResolvedValueOnce(false);
    expect(await link()).toBeNull();
    vi.mocked(membersMayJoin).mockRejectedValueOnce(new Error("no database"));
    expect(await link()).toBeNull();
    vi.useFakeTimers();
    try {
      const slow = link();
      await vi.advanceTimersByTimeAsync(2000);
      expect(await slow).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("offers the sample tour and treats the bottles as decoration", async () => {
    const html = await render();
    expect(html).toContain('href="/pilot/tour"');
    expect(html.match(/<img /g)).toHaveLength(5);
    expect(html.match(/<img [^>]*alt=""/g)).toHaveLength(5);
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
    expect(html).toContain("Sign in to Terroir");
    expect(html).toContain('autoComplete="current-password"');
    expect(html).not.toMatch(/Confirm password|Create account|Check your inbox|reset link|magic link|\$ACTION_/);
  });

  it.each(["__proto__", "constructor", "toString"])("renders safely for an unknown error query: %s", async (error) => {
    const html = await render({ error });
    expect(html).toContain("Sign in to Terroir");
    expect(html).not.toContain('role="alert"');
  });
});
