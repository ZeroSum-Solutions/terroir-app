// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureRequestError: vi.fn(), captureRouterTransitionStart: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);
const observer = vi.hoisted(() => ({ observePilotFailures: vi.fn(), reportUncaught: vi.fn() }));
vi.mock("./failure-observer", () => observer);

const TOKEN = "synthetic_hash_0123456789";
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
afterEach(() => vi.unstubAllEnvs());

describe("telemetry configuration", () => {
  it("records no session replay in the browser", async () => {
    await import("../../../instrumentation-client");
    const options = sentry.init.mock.calls[0][0];
    expect(options).toMatchObject({ replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 0, sendDefaultPii: false });
    expect(options.integrations).toBeUndefined();
  });

  it("never attaches local variables, in any environment", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await import("../../../sentry.server.config");
    expect(sentry.init.mock.calls[0][0]).toMatchObject({ includeLocalVariables: false, sendDefaultPii: false });
  });

  it.each(["instrumentation-client", "sentry.server.config", "sentry.edge.config"])("takes one-time tokens and request bodies out of everything that %s sends", async (file) => {
    await import(`../../../${file}`);
    const { beforeSend, beforeSendTransaction, beforeSendLog } = sentry.init.mock.calls[0][0];
    const address = `https://app.example.test/login/reset?next=1&token_hash=${TOKEN}`;
    const event = () => ({
      message: `failed at ${address}#x`, transaction: "GET /login/reset",
      request: { url: address, query_string: `token_hash=${TOKEN}&next=1`, headers: { Referer: `${address}` }, data: `{"tokenHash":"${TOKEN}"}` },
      breadcrumbs: [{ category: "navigation", data: { from: `/login/resettoken_hash=${TOKEN}`, to: "/login/reset" } }],
      contexts: { trace: { data: { "url.full": `https://app.example.test/login/reset#token_hash=${TOKEN}`, "url.query": { token_hash: TOKEN } } } },
      spans: [{ description: `GET /login/reset?token_hash%3D${TOKEN}`, data: { "http.query": `?token_hash=${TOKEN}` } }],
      extra: { landing: `https://app.example.test/#access_token=${TOKEN}&refresh_token=${TOKEN}&type=recovery` },
    });
    for (const sent of [beforeSend(event(), {}), beforeSendTransaction(event(), {}), beforeSendLog({ level: "info", message: address, attributes: { address } })]) {
      expect(JSON.stringify(sent)).not.toContain(TOKEN);
      expect(JSON.stringify(sent)).toContain("https://app.example.test/login/reset?next=1&token_hash=[removed]");
    }
    expect(beforeSend(event(), {})).toMatchObject({ transaction: "GET /login/reset", request: { query_string: "token_hash=[removed]&next=1" } });
  });

  it("starts the local observer once on the Node server and forwards uncaught errors to it", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const { register, onRequestError } = await import("../../../instrumentation");
    await register();
    expect(observer.observePilotFailures).toHaveBeenCalledTimes(1);
    const error = new Error("x");
    const request = { path: "/pilot?email=x", method: "GET", headers: {} };
    const context = { routerKind: "App Router", routePath: "/pilot", routeType: "render", revalidateReason: undefined } as const;
    await onRequestError(error, request, context);
    expect(observer.reportUncaught).toHaveBeenCalledWith(error, request, context);
    expect(sentry.captureRequestError).toHaveBeenCalledWith(error, request, context);
  });

  it("does not load the Node observer on the edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    const { register } = await import("../../../instrumentation");
    await register();
    expect(observer.observePilotFailures).not.toHaveBeenCalled();
  });
});
