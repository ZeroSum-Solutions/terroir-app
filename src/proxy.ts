import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/auth/redirects";
import { NOT_FOUND_DOCUMENT, NOT_FOUND_DOCUMENT_CSP } from "@/lib/pilot/not-found-document";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";
import { createNonce, pageContentPolicy, strictTransportSecurity } from "@/lib/security/content-policy";
import { NON_PAGE_CSP } from "@/lib/security/response-headers";

const ROUTER_TRANSPORT_HEADERS = [
  "next-action", "rsc", "next-router-state-tree", "next-router-prefetch",
  "next-router-segment-prefetch", "next-url", "next-hmr-refresh",
];
// Document-only entrances: a router fetch or action against them stays denied.
const DOCUMENT_ONLY_PAGES = new Set(["/login", "/"]);

function hasRouterTransport(request: NextRequest): boolean {
  return ROUTER_TRANSPORT_HEADERS.some((name) => request.headers.has(name));
}

/**
 * A top-level browser navigation to a denied address gets the branded page.
 * When public/sw.js passes one on, the browser sends "empty" with "navigate".
 * Every API, asset, router, script or non-GET request keeps the plain denial.
 * Both bodies are constants, so neither says which addresses exist.
 */
function isBrowserDocumentRequest(request: NextRequest): boolean {
  const destination = request.headers.get("sec-fetch-dest");
  return request.method === "GET"
    && (destination === "document" || destination === "empty" && request.headers.get("sec-fetch-mode") === "navigate")
    && !/^\/(api|_next)(\/|$)/i.test(request.nextUrl.pathname)
    && !hasRouterTransport(request);
}

function notFound(request: NextRequest): NextResponse {
  const headers = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (isBrowserDocumentRequest(request)) {
    return new NextResponse(NOT_FOUND_DOCUMENT, {
      status: 404,
      headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": NOT_FOUND_DOCUMENT_CSP },
    });
  }
  return new NextResponse("Not found.", {
    status: 404,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": NON_PAGE_CSP },
  });
}

/** Next reads the nonce from the request's policy and puts it on its own scripts. */
function passPage(request: NextRequest): NextResponse {
  const policy = pageContentPolicy(createNonce());
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export function proxy(request: NextRequest): NextResponse {
  const response = respond(request);
  const transport = strictTransportSecurity();
  if (transport) response.headers.set("Strict-Transport-Security", transport);
  return response;
}

function respond(request: NextRequest): NextResponse {
  const route = classifyPilotRoute(request.nextUrl.pathname, request.method);

  const deniedDocumentTransport = DOCUMENT_ONLY_PAGES.has(request.nextUrl.pathname) && hasRouterTransport(request);

  if (route === "denied" || deniedDocumentTransport) return notFound(request);

  if (route === "candidate-api" && !["GET", "HEAD"].includes(request.method)) {
    let allowed = false;
    try { allowed = request.headers.get("origin") === getAppOrigin(); } catch { /* Invalid runtime origins fail closed. */ }
    if (!allowed) return NextResponse.json({ message: "Request not allowed." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  return route === "candidate-page" ? passPage(request) : NextResponse.next();
}

export const config = {
  // Containment must run before pages, APIs and public-file routing. The
  // policy itself carries the small asset allowlist; no extension bypass.
  matcher: ["/:path*"],
};
