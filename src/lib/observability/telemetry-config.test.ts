// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureRequestError: vi.fn(), captureRouterTransitionStart: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);
const observer = vi.hoisted(() => ({ observePilotFailures: vi.fn(), reportUncaught: vi.fn() }));
vi.mock("./failure-observer", () => observer);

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
