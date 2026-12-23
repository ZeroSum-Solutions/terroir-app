// @vitest-environment node
// The installed Sentry SDK with our scrubbers and a transport that keeps what it would send: which hooks it really calls.
import * as Sentry from "@sentry/nextjs";
import { afterAll, expect, it } from "vitest";

import { REPORT_SCRUBBERS } from "./scrub-report";

const TOKEN = "synthetic_hash_0123456789";
const sent: string[] = [];
afterAll(async () => { await Sentry.close(1000); });

it("sends no token in an error, a transaction, its spans or a breadcrumb, and keeps none in its breadcrumbs", async () => {
  Sentry.init({
    dsn: "https://public@sentry.example.test/1", tracesSampleRate: 1, defaultIntegrations: false, ...REPORT_SCRUBBERS,
    transport: (options: Parameters<typeof Sentry.createTransport>[0]) => Sentry.createTransport(options, async ({ body }) => {
      sent.push(typeof body === "string" ? body : new TextDecoder().decode(body));
      return { statusCode: 200 };
    }),
  });
  const address = `https://app.example.test/login/reset?token_hash=${TOKEN}`;
  Sentry.addBreadcrumb({ category: "navigation", message: `kept {"tokenHash":"${TOKEN}"}`, data: { to: address } });
  expect(JSON.stringify(Sentry.getIsolationScope().getScopeData().breadcrumbs)).toContain("token_hash=[removed]");
  expect(JSON.stringify(Sentry.getIsolationScope().getScopeData().breadcrumbs)).not.toContain(TOKEN);

  Sentry.startSpan({ name: "root", attributes: { "url.full": address } }, () => {
    Sentry.startSpan({ name: `GET ${encodeURIComponent(address)}`, attributes: { "url.full": address } }, () => undefined);
  });
  Sentry.captureException(new Error(`failed at ${address}`));
  await Sentry.flush(2000);

  const all = sent.join("\n");
  for (const part of ['"type":"transaction"', "GET https%3A", "failed at", "kept "]) expect(all).toContain(part);
  expect(all).toContain("[removed]");
  expect(all).not.toContain(TOKEN);
});
