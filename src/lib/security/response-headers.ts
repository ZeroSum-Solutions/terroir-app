/**
 * Headers that are the same for every response. next.config.ts sends them, so
 * they also cover answers the proxy writes itself. This module has no imports
 * because Next loads it while reading the config.
 */

/**
 * Policy for everything that is not a page: API answers, exports, photos,
 * static files and plain denials. Nothing in them may load, run or be framed.
 *
 * Next keeps a header that is already set and drops the route handler's copy,
 * so this value replaces a route's own policy. It must stay at least as strict
 * as every one of them (today the photo route's "default-src 'none'").
 */
export const NON_PAGE_CSP =
  "default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * The two offline files need one thing each beyond that. The worker's own policy
 * governs its requests: it saves the offline page and passes page opens on to this
 * site. The page has one inline style, allowed by the hash of its exact bytes.
 */
export const OFFLINE_WORKER_CSP = `${NON_PAGE_CSP}; connect-src 'self'`;
export const OFFLINE_PAGE_CSP =
  `${NON_PAGE_CSP}; style-src 'sha256-0B+XbrQwOWqynF5tUab+427aNYJEi2bM516EfbI031Q='`;
/** Exact addresses. next.config.ts lists them after the shared policy; the later entry wins. */
export const OFFLINE_FILE_POLICIES = [
  { source: "/sw.js", policy: OFFLINE_WORKER_CSP },
  { source: "/offline.html", policy: OFFLINE_PAGE_CSP },
];

/**
 * No pilot screen opens the camera, microphone or location from script. Photos
 * come from a file input, which this policy does not affect. A screen that
 * starts using one of these must change its entry to (self).
 */
export const PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=()";

export const STATIC_SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: "Content-Security-Policy", value: NON_PAGE_CSP },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Same-origin requests keep their Origin header, which the proxy's write check needs.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
];

/**
 * Sign-in and reset links carry one-time codes in their address, so these routes
 * send no referrer at all. Next would drop the routes' own copy in favour of the shared
 * value, so next.config.ts sets the stricter one for them; the later entry wins.
 */
export const NO_REFERRER = { key: "Referrer-Policy", value: "no-referrer" };
export const NO_REFERRER_PATHS = ["/auth/:path*", "/api/dev-login", "/login/reset/:path*"];
