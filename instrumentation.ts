/**
 * Server registration hook. Next runs `register()` once at startup, before the
 * first request.
 *
 * Failures are reported locally: one JSON line on stderr with a reference (see
 * src/lib/observability). Pilot routes answer 503 from their own catches, so
 * the observer watches responses; `onRequestError` covers errors nothing caught.
 *
 * Sentry (BND-032 / INT-010) is initialised per runtime and stays inert while
 * no DSN is set.
 */
import * as Sentry from "@sentry/nextjs";
import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { observePilotFailures } = await import("./src/lib/observability/failure-observer");
    observePilotFailures();
    const { keepCleaningUpPhotos } = await import("./src/adapters/pilot/media/photo-clean-up");
    keepCleaningUpPhotos();
    await import("./sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { reportUncaught } = await import("./src/lib/observability/failure-observer");
    reportUncaught(error, request, context);
  }
  Sentry.captureRequestError(error, request, context);
};
