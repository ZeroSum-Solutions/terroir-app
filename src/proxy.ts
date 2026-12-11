import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/auth/redirects";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";

export function proxy(request: NextRequest) {
  const route = classifyPilotRoute(request.nextUrl.pathname, request.method);

  const deniedLoginTransport = request.nextUrl.pathname === "/login" && [
    "next-action", "rsc", "next-router-state-tree", "next-router-prefetch",
    "next-router-segment-prefetch", "next-url",
  ].some((name) => request.headers.has(name));

  if (route === "denied" || deniedLoginTransport) {
    return new NextResponse("Not found.", {
      status: 404,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (route === "candidate-api" && !["GET", "HEAD"].includes(request.method)) {
    let allowed = false;
    try { allowed = request.headers.get("origin") === getAppOrigin(); } catch { /* Invalid runtime origins fail closed. */ }
    if (!allowed) return NextResponse.json({ message: "Request not allowed." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  return NextResponse.next();
}

export const config = {
  // Containment must run before pages, APIs and public-file routing. The
  // policy itself carries the small asset allowlist; no extension bypass.
  matcher: ["/:path*"],
};
