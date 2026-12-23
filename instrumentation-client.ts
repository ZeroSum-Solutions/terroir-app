/**
 * BND-032 / INT-010 — Sentry browser instrumentation.
 *
 * Runs on every page load. Uses NEXT_PUBLIC_SENTRY_DSN because the DSN
 * is embedded in the client bundle by design (it's a public identifier,
 * not a secret).
 *
 * Session replay is off: a recording would hold costs, names and emails from
 * the screen. Turning it on needs the owner's approval of where it is sent.
 */
import * as Sentry from "@sentry/nextjs";
import { REPORT_SCRUBBERS } from "./src/lib/observability/scrub-report";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment:
    process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,

  tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,

  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 0,

  // See sentry.server.config.ts for the sendDefaultPii=false rationale.
  sendDefaultPii: false,
  enableLogs: true,
  ...REPORT_SCRUBBERS,
});

// App Router navigation instrumentation — connects client transitions
// to the server-side trace so a click-through spans the whole stack.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
