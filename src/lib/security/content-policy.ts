import { createHash, randomBytes } from "node:crypto";
import { getAppOrigin } from "@/lib/auth/redirects";
import { GLOBAL_ERROR_SCRIPT, LAYOUT_SCRIPT } from "./inline-scripts";

/**
 * Page policy: a nonce for Next's own inline scripts and a fixed hash for each
 * of Terroir's two inline scripts.
 *
 * Next writes a different inline data script into every page, so hashes alone
 * cannot cover them, and its build-time integrity option covers script files
 * only. A nonce needs every page to be rendered per request. The cost: pages
 * are never served from a prerender or a CDN, and link prefetch no longer
 * fetches a whole static page. The root layout opts in with `connection()`.
 */
const INLINE_SCRIPT_HASHES = [LAYOUT_SCRIPT, GLOBAL_ERROR_SCRIPT].map(
  (script) => `'sha256-${createHash("sha256").update(script, "utf8").digest("base64")}'`,
);

export function createNonce(): string {
  return randomBytes(16).toString("base64");
}

export function pageContentPolicy(nonce: string, development = process.env.NODE_ENV === "development"): string {
  return [
    "default-src 'self'",
    // React's development build uses eval for error stacks; production never does.
    `script-src 'self' 'nonce-${nonce}' ${INLINE_SCRIPT_HASHES.join(" ")}${development ? " 'unsafe-eval'" : ""}`,
    // React writes style attributes, which neither a nonce nor a plain hash can allow.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    // Error reporting straight from the browser needs its own reviewed origin here.
    `connect-src 'self'${development ? " ws:" : ""}`,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const HSTS_ONE_YEAR = "max-age=31536000";

/** Takes a hostname the URL parser has already written in its one normal form. */
function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/\.$/, ""); // "localhost." is the same host, written fully.
  return host === "localhost" || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host)
    || host === "[::1]" || /^\[::ffff:7f[0-9a-f]{2}:/.test(host); // 127.x.x.x inside IPv6
}

/**
 * Browsers remember this header, so it is sent only for a configured HTTPS
 * origin that is not loopback, and it never speaks for other subdomains.
 */
export function strictTransportSecurity(): string | null {
  try {
    const origin = new URL(getAppOrigin());
    return origin.protocol === "https:" && !isLoopback(origin.hostname) ? HSTS_ONE_YEAR : null;
  } catch {
    return null; // No valid origin is configured, so promise nothing.
  }
}
