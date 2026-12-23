import type { NextConfig } from "next";
import path from "node:path";
import { NO_REFERRER, NO_REFERRER_PATHS, OFFLINE_FILE_POLICIES, STATIC_SECURITY_HEADERS } from "./src/lib/security/response-headers";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  devIndicators: false,
  // Let the candidate proxy deny unregistered trailing-slash variants instead
  // of redirecting them to an allowlisted handler before proxy evaluation.
  skipTrailingSlashRedirect: true,
  // Preserve Flight headers for document-only /login denial in the proxy.
  // Root chose this global normalization change; full route regression is required.
  skipProxyUrlNormalize: true,
  serverExternalPackages: ["puppeteer", "@anthropic-ai/sdk", "exceljs"],
  turbopack: {
    root: path.resolve(__dirname),
  },
  // Every response starts from these; the proxy replaces the content policy on pages.
  // There is no redirects() here: Next answers those before it adds any header. An old
  // address goes to the proxy, which denies it with the full set. One exception remains:
  // Next answers a doubled slash (//host/x) with its own bare 308 before this list applies.
  async headers() {
    return [
      { source: "/:path*", headers: STATIC_SECURITY_HEADERS },
      ...NO_REFERRER_PATHS.map((source) => ({ source, headers: [NO_REFERRER] })),
      ...OFFLINE_FILE_POLICIES.map(({ source, policy }) => ({ source, headers: [{ key: "Content-Security-Policy", value: policy }] })),
    ];
  },
};

// Candidate builds have no Sentry upload target or build-time telemetry wrapper.
// Reintroduce observability only with a reviewed candidate destination.
export default nextConfig;
