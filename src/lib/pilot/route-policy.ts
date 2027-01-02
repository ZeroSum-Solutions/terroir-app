export type PilotRouteKind =
  | "candidate-page"
  | "candidate-api"
  | "required-asset"
  | "denied";

export const CANDIDATE_PAGES: ReadonlySet<string> = new Set([
  "/pilot", "/pilot/receiving", "/pilot/start",
  "/pilot/service", "/pilot/count", "/pilot/collection", "/pilot/discovery",
  "/pilot/today", "/pilot/cellar", "/pilot/tour", "/pilot/setup", "/pilot/setup/venue", "/pilot/team", "/pilot/purchasing", "/pilot/account",
  // Consumer side: exact pages, with ids in the query. Signed-out people reach these too, so each page decides what it shows.
  "/pilot/age", "/pilot/bottles", "/pilot/clubs", "/pilot/clubs/club", "/pilot/clubs/event",
  "/pilot/feed", "/pilot/feed/post", "/pilot/inbox", "/pilot/inbox/chat", "/pilot/label",
  "/pilot/learn", "/pilot/learn/lesson", "/pilot/market", "/pilot/market/listing",
  "/pilot/people", "/pilot/people/join", "/pilot/people/me", "/pilot/producers", "/pilot/producers/manage",
  "/pilot/safety", "/pilot/safety/desk", "/pilot/storage", "/pilot/storage/unit", "/pilot/story", "/pilot/wines",
]);

/** Pages served as whole documents only: GET, never HEAD, a router fetch or an action. */
export const DOCUMENT_ONLY_PAGES: ReadonlySet<string> = new Set(["/", "/login", "/login/forgot", "/login/reset"]);

const CANDIDATE_API_METHODS = new Map<string, ReadonlySet<string>>([
  ["/api/health", new Set(["GET", "HEAD"])],
  ["/api/pilot/catalog", new Set(["GET", "HEAD"])],
  ["/api/pilot/session", new Set(["POST", "DELETE"])],
  // Forgotten password, for signed-out people: ask for a link, then spend it and set the new password in one request.
  ["/api/pilot/session/recovery", new Set(["POST"])],
  ["/api/pilot/session/recovery/password", new Set(["POST"])],
  // The signed-in person's own account: who they are, and their own password.
  ["/api/pilot/account", new Set(["GET"])],
  ["/api/pilot/account/password", new Set(["POST"])],
  // Receiving. Each entry lists only the methods its handler exports: the
  // lookup route exports GET and the commit route exports POST, so a HEAD or a
  // GET against the commit path stays denied rather than reaching a handler
  // that would answer 405 and confirm the path exists.
  ["/api/pilot/receiving/lookup", new Set(["GET"])],
  ["/api/pilot/receiving/match", new Set(["POST"])],
  ["/api/pilot/receiving", new Set(["POST"])],
  ["/api/pilot/receiving/cost-permission", new Set(["GET"])],
  ["/api/pilot/receiving/cost-draft", new Set(["GET", "POST"])],
  ["/api/pilot/receiving/correction", new Set(["POST"])],
  ["/api/pilot/receiving/history", new Set(["GET"])],
  ["/api/pilot/receiving/export", new Set(["GET"])],
  // Agent proposals (0170) and scoped turns (0171/0172): propose, then person-only decisions.
  ["/api/pilot/agent/turn", new Set(["POST"])],
  ["/api/pilot/agent/conversations", new Set(["GET"])],
  ["/api/pilot/agent/proposals", new Set(["GET", "POST"])],
  ["/api/pilot/agent/proposals/confirm", new Set(["POST"])],
  ["/api/pilot/agent/proposals/reject", new Set(["POST"])],
  ["/api/pilot/agent/proposals/undo", new Set(["POST"])],
  ["/api/pilot/agent/proposals/cost", new Set(["GET"])],
  ["/api/pilot/workspaces", new Set(["GET"])],
  ["/api/pilot/stock", new Set(["GET"])],
  ["/api/pilot/stock/open-age", new Set(["GET"])],
  ["/api/pilot/stock/operation", new Set(["GET"])],
  ["/api/pilot/stock/export", new Set(["GET"])],
  ["/api/pilot/service", new Set(["POST"])],
  ["/api/pilot/service/losses", new Set(["GET"])],
  ["/api/pilot/physical/history", new Set(["GET"])],
  ["/api/pilot/physical/history/bottles", new Set(["GET"])],
  ["/api/pilot/count", new Set(["POST"])],
  ["/api/pilot/pos", new Set(["GET", "POST"])],
  ["/api/pilot/pos/import", new Set(["GET", "POST"])],
  ["/api/pilot/pos/mappings", new Set(["GET", "POST"])],
  ["/api/pilot/reconciliation", new Set(["GET"])],
  ["/api/pilot/purchasing", new Set(["GET"])],
  ["/api/pilot/brief", new Set(["GET"])],
  ["/api/pilot/places", new Set(["GET", "POST"])],
  ["/api/pilot/collection", new Set(["GET", "POST"])],
  ["/api/pilot/collection/export", new Set(["GET"])],
  ["/api/pilot/collection/photo", new Set(["GET", "POST"])],
  ["/api/pilot/discovery", new Set(["GET"])],
  ["/api/pilot/discovery/advice", new Set(["POST"])],
  ["/api/pilot/discovery/recheck", new Set(["POST"])],
  ["/api/pilot/discovery/facts", new Set(["POST"])],
  // Restaurant onboarding (0175): the signed-in account's setup, owner-only venues, wine list and team.
  ["/api/pilot/setup", new Set(["GET", "POST"])],
  ["/api/pilot/setup/venues", new Set(["POST"])],
  ["/api/pilot/setup/wines", new Set(["POST"])],
  ["/api/pilot/setup/cellar-import", new Set(["POST"])],
  ["/api/pilot/setup/venue-settings", new Set(["GET", "POST"])],
  ["/api/pilot/team", new Set(["GET", "POST"])],
  ["/api/pilot/team/revoke", new Set(["POST"])],
  // Consumer side, one route per lane, and a second one for the tastings of clubs: GET reads and POST takes every command. The proxy checks
  // the origin of a POST and cannot tell who is signed in, so each handler decides who may read or write.
  ["/api/pilot/age", new Set(["GET", "POST"])],
  ["/api/pilot/bottles", new Set(["GET", "POST"])],
  ["/api/pilot/clubs", new Set(["GET", "POST"])],
  ["/api/pilot/clubs/events", new Set(["GET", "POST"])],
  ["/api/pilot/feed", new Set(["GET", "POST"])],
  ["/api/pilot/inbox", new Set(["GET", "POST"])],
  ["/api/pilot/label", new Set(["GET", "POST"])],
  ["/api/pilot/learn", new Set(["GET", "POST"])],
  ["/api/pilot/market", new Set(["GET", "POST"])],
  ["/api/pilot/media", new Set(["GET", "POST"])],
  ["/api/pilot/people", new Set(["GET", "POST"])],
  ["/api/pilot/producers", new Set(["GET", "POST"])],
  ["/api/pilot/reviews", new Set(["GET", "POST"])],
  ["/api/pilot/safety", new Set(["GET", "POST"])],
  ["/api/pilot/storage", new Set(["GET", "POST"])],
  ["/api/pilot/story", new Set(["GET", "POST"])],
  ["/api/pilot/wines", new Set(["GET", "POST"])],
]);

const REQUIRED_ASSETS = new Set([
  // Exact development endpoint required by the guarded local Next server.
  // Production has no matching handler; do not widen this to /_next/*.
  "/_next/webpack-hmr",
  "/apple-icon.png",
  "/favicon.ico",
  "/icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/manifest.webmanifest",
  // The offline worker and the one public page it stores.
  "/sw.js",
  "/offline.html",
]);

const AGENT_CONVERSATION_PATH =
  /^\/api\/pilot\/agent\/conversations\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const AGENT_CONVERSATION_METHODS: ReadonlySet<string> = new Set(["GET", "DELETE"]);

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
  // Sign-in, password reset and the root entrance are document reads only; HEAD and
  // actions stay closed. The root only redirects to /login or /pilot.
  if (DOCUMENT_ONLY_PAGES.has(pathname) && method === "GET") return "candidate-page";
  if (isReadMethod(method) && CANDIDATE_PAGES.has(pathname)) {
    return "candidate-page";
  }
  if (CANDIDATE_API_METHODS.get(pathname)?.has(method)) {
    return "candidate-api";
  }
  if (AGENT_CONVERSATION_PATH.test(pathname) && AGENT_CONVERSATION_METHODS.has(method)) {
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
