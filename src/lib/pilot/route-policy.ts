export type PilotRouteKind =
  | "candidate-page"
  | "candidate-api"
  | "required-asset"
  | "denied";

const CANDIDATE_PAGES = new Set([
  "/pilot", "/pilot/receiving", "/pilot/design", "/pilot/start",
  "/pilot/service", "/pilot/count", "/pilot/collection", "/pilot/discovery",
  "/pilot/today",
  "/practice", "/practice/wines", "/practice/count", "/practice/service",
  "/practice/collector", "/practice/collector/cellar", "/practice/collector/tonight", "/practice/collector/activity",
]);

const CANDIDATE_API_METHODS = new Map<string, ReadonlySet<string>>([
  ["/api/health", new Set(["GET", "HEAD"])],
  ["/api/pilot/catalog", new Set(["GET", "HEAD"])],
  ["/api/pilot/session", new Set(["POST", "DELETE"])],
  // Receiving. Each entry lists only the methods its handler exports: the
  // lookup route exports GET and the commit route exports POST, so a HEAD or a
  // GET against the commit path stays denied rather than reaching a handler
  // that would answer 405 and confirm the path exists.
  ["/api/pilot/receiving/lookup", new Set(["GET"])],
  ["/api/pilot/receiving", new Set(["POST"])],
  ["/api/pilot/receiving/cost-permission", new Set(["GET"])],
  ["/api/pilot/receiving/cost-draft", new Set(["GET", "POST"])],
  ["/api/pilot/receiving/correction", new Set(["POST"])],
  ["/api/pilot/receiving/history", new Set(["GET"])],
  ["/api/pilot/receiving/export", new Set(["GET"])],
  // Agent proposals (0170): list and propose, then person-only decisions.
  ["/api/pilot/agent/proposals", new Set(["GET", "POST"])],
  ["/api/pilot/agent/proposals/confirm", new Set(["POST"])],
  ["/api/pilot/agent/proposals/reject", new Set(["POST"])],
  ["/api/pilot/agent/proposals/undo", new Set(["POST"])],
  ["/api/pilot/agent/proposals/cost", new Set(["GET"])],
  ["/api/pilot/workspaces", new Set(["GET"])],
  ["/api/pilot/stock", new Set(["GET"])],
  ["/api/pilot/stock/export", new Set(["GET"])],
  ["/api/pilot/service", new Set(["POST"])],
  ["/api/pilot/physical/history", new Set(["GET"])],
  ["/api/pilot/physical/history/bottles", new Set(["GET"])],
  ["/api/pilot/count", new Set(["POST"])],
  ["/api/pilot/pos", new Set(["GET", "POST"])],
  ["/api/pilot/pos/import", new Set(["GET", "POST"])],
  ["/api/pilot/pos/mappings", new Set(["GET", "POST"])],
  ["/api/pilot/places", new Set(["GET", "POST"])],
  ["/api/pilot/collection", new Set(["GET", "POST"])],
  ["/api/pilot/collection/export", new Set(["GET"])],
  ["/api/pilot/collection/photo", new Set(["GET", "POST"])],
  ["/api/pilot/discovery", new Set(["GET"])],
  ["/api/pilot/discovery/advice", new Set(["POST"])],
  ["/api/pilot/discovery/recheck", new Set(["POST"])],
  ["/api/pilot/discovery/facts", new Set(["POST"])],
]);

const REQUIRED_ASSETS = new Set([
  // Exact development endpoint required by the guarded local Next server.
  // Production has no matching handler; do not widen this to /_next/*.
  "/_next/webpack-hmr",
  "/apple-icon.png",
  "/favicon.ico",
  "/icon.png",
  "/fonts/instrument-sans.woff2",
  "/photos/bottle-red.jpg",
  "/photos/bottle-rose.jpg",
  "/photos/bottle-sparkling.jpg",
  "/photos/bottle-white.jpg",
  "/photos/bottles-row.jpg",
  "/photos/chip-red.jpg",
  "/photos/chip-rose.jpg",
  "/photos/chip-sparkling.jpg",
  "/photos/chip-white.jpg",
  "/photos/glass-empty.jpg",
  "/photos/hands.jpg",
  "/photos/lens-bead.jpg",
  "/photos/pour.jpg",

  // Reviewed Lit Rack font files and their copied notices. Exact paths only:
  // registering these reads does not expose the public directory or writers.
  "/icon.svg",
  "/terroir-v3/fonts/geist-normal-latin.woff2",
  "/terroir-v3/fonts/geist-normal-latin-ext.woff2",
  "/terroir-v3/fonts/geist-mono-normal-latin.woff2",
  "/terroir-v3/fonts/geist-mono-normal-latin-ext.woff2",
  "/terroir-v3/fonts/newsreader-normal-latin.woff2",
  "/terroir-v3/fonts/newsreader-normal-latin-ext.woff2",
  "/terroir-v3/fonts/newsreader-italic-latin.woff2",
  "/terroir-v3/fonts/newsreader-italic-latin-ext.woff2",
  "/terroir-v3/fonts/geist-OFL.txt",
  "/terroir-v3/fonts/geistmono-OFL.txt",
  "/terroir-v3/fonts/newsreader-OFL.txt",
  "/terroir-v3/identity/icons-LICENSE.txt",
  "/terroir-v3/NOTICE.md",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/manifest.webmanifest",
]);

function isNextStaticAsset(pathname: string): boolean {
  return pathname.startsWith("/_next/static/");
}

function isReadMethod(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

/**
 * Candidate exposure is additive and exact. New pilot pages, handlers and
 * Auth exchanges remain unreachable until their concrete paths are reviewed
 * and registered here.
 */
export function classifyPilotRoute(
  pathname: string,
  method: string,
): PilotRouteKind {
  // Login is an anonymous document read only; HEAD and actions stay closed.
  if (pathname === "/login" && method === "GET") return "candidate-page";
  if (isReadMethod(method) && CANDIDATE_PAGES.has(pathname)) {
    return "candidate-page";
  }
  if (CANDIDATE_API_METHODS.get(pathname)?.has(method)) {
    return "candidate-api";
  }
  if (
    isReadMethod(method) &&
    (REQUIRED_ASSETS.has(pathname) || isNextStaticAsset(pathname))
  ) {
    return "required-asset";
  }
  // /monitoring was the legacy Sentry tunnel. Candidate telemetry has no
  // approved destination, so it receives no exception here.
  return "denied";
}
