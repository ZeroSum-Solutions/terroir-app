// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureRequestError: vi.fn(), captureRouterTransitionStart: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);
const observer = vi.hoisted(() => ({ observePilotFailures: vi.fn(), reportUncaught: vi.fn() }));
vi.mock("./failure-observer", () => observer);
const photos = vi.hoisted(() => ({ keepCleaningUpPhotos: vi.fn() }));
vi.mock("@/adapters/pilot/media/photo-clean-up", () => photos);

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

  it("finds a token in every form a log or an address can carry it", async () => {
    await import("../../../sentry.server.config");
    const { beforeSend } = sentry.init.mock.calls[0][0];
    const json = JSON.stringify({ tokenHash: TOKEN, next: 1 });
    const forms = [
      json, JSON.stringify({ body: json }), JSON.stringify([JSON.stringify({ body: json })]), JSON.stringify({ tokenHash: TOKEN }, null, 2),
      `{ tokenHash: '${TOKEN}', next: 1 }`, `tokenHash=${TOKEN}`, `accessToken: ${TOKEN}`, `"refreshToken" : "${TOKEN}"`,
      ...["token_hash=", "tokenHash=", '"access_token":"'].flatMap((start) => {
        const once = encodeURIComponent(`${start}${TOKEN}`);
        return [once, encodeURIComponent(once), encodeURIComponent(encodeURIComponent(once))];
      }),
    ];
    for (const text of forms) {
      const { message } = beforeSend({ message: text }, {});
      expect(message, text).not.toContain(TOKEN);
      expect(message, text).toContain("[removed]");
      expect(beforeSend({ message }, {}).message, "a second pass changes nothing").toBe(message);
    }
    expect(JSON.parse(beforeSend({ message: JSON.stringify({ body: json }) }, {}).message)).toEqual({ body: '{"tokenHash":"[removed]","next":1}' });
    expect(beforeSend({ extra: { tokenHash: TOKEN, note: "the token hash is wrong" } }, {})).toEqual({ extra: { tokenHash: "[removed]", note: "the token hash is wrong" } });
  });

  it.each(["instrumentation-client", "sentry.server.config", "sentry.edge.config"])("cleans spans and breadcrumbs before %s keeps them", async (file) => {
    await import(`../../../${file}`);
    const { beforeSendSpan, beforeBreadcrumb } = sentry.init.mock.calls[0][0];
    // Only what a breadcrumb says itself: a logged page element is live, large and may throw when read.
    const live = Object.defineProperty({}, "read", { enumerable: true, get() { throw new Error("read"); } });
    const crumb = beforeBreadcrumb({ message: `tokenHash: ${TOKEN}`, data: { to: `/login/reset#token_hash=${TOKEN}`, tokenHash: TOKEN, status: 200, arguments: [live] } });
    expect(crumb).toEqual({ message: "tokenHash: [removed]", data: { to: "/login/reset#token_hash=[removed]", tokenHash: "[removed]", status: 200, arguments: [live] } });
    expect(crumb.data.arguments[0]).toBe(live);
    expect(beforeBreadcrumb({ category: "ui.click" })).toEqual({ category: "ui.click" });
    expect(beforeSendSpan({ description: `GET /?token_hash%253D${TOKEN}`, data: { "url.full": `https://app.example.test/#token_hash=${TOKEN}` } }))
      .toEqual({ description: "GET /?token_hash%253D[removed]", data: { "url.full": "https://app.example.test/#token_hash=[removed]" } });
  });

  it("finds a token beside its name, and copies what it may not change", async () => {
    await import("../../../sentry.server.config");
    const { beforeSend, beforeSendLog } = sentry.init.mock.calls[0][0];
    const circle: Record<string, unknown> = { note: `?token_hash=${TOKEN}` };
    circle.self = circle;
    const event = Object.freeze({
      request: Object.freeze({ query_string: Object.freeze([Object.freeze(["token_hash", TOKEN]), Object.freeze(["next", "1"])]), data: TOKEN }),
      extra: Object.freeze({ fields: [{ name: "token_hash", value: TOKEN }, { key: "access_token", value: TOKEN }, { name: "table", value: "4" }], get address() { return `/login/reset?token_hash=${TOKEN}`; }, page: new URL(`https://app.example.test/?token_hash=${TOKEN}`), at: new Date(0), none: null }),
    });
    const sent = beforeSend(event, {});
    expect(JSON.stringify(sent)).not.toContain(TOKEN);
    expect(sent).toEqual({
      request: { query_string: [["token_hash", "[removed]"], ["next", "1"]] },
      extra: { fields: [{ name: "token_hash", value: "[removed]" }, { key: "access_token", value: "[removed]" }, { name: "table", value: "4" }], address: "/login/reset?token_hash=[removed]", page: "https://app.example.test/?token_hash=[removed]", at: "1970-01-01T00:00:00.000Z", none: null },
    });
    const log = beforeSendLog(circle);
    expect([log.note, log.self === log]).toEqual(["?token_hash=[removed]", true]);
  });

  it("starts the local observer once on the Node server and forwards uncaught errors to it", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const { register, onRequestError } = await import("../../../instrumentation");
    await register();
    expect(observer.observePilotFailures).toHaveBeenCalledTimes(1);
    expect(photos.keepCleaningUpPhotos).toHaveBeenCalledTimes(1);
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
    expect(photos.keepCleaningUpPhotos).not.toHaveBeenCalled();
  });
});
