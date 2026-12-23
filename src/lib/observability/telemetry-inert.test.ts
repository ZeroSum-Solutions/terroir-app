// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("the real error client sends nothing while no DSN is set", async () => {
  vi.stubEnv("SENTRY_DSN", undefined);
  const send = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", send);
  await import("../../../sentry.server.config");
  const client = Sentry.getClient();
  expect(client).toBeDefined();
  expect(client?.getDsn()).toBeUndefined();
  expect(client?.getTransport()).toBeUndefined();
  Sentry.captureException(new Error("synthetic"));
  await Sentry.flush(500);
  expect(send).not.toHaveBeenCalled();
});
