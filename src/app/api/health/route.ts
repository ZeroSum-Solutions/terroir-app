import { NextResponse } from "next/server";
import http from "node:http";
import https from "node:https";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

class ProbeTimeoutError extends Error {}

export type AssistantMode = "offline" | "guided-demo" | "live";
type DbState = "connected" | "error" | "unconfigured";
type DbReason = "upstream_non_2xx" | "timeout" | "probe_failed";

const GIT_SHA_RE = /^[a-f0-9]{7,40}$/i;
const PROBE_TIMEOUT_MS = 3000;

/**
 * Liveness + bounded DB-readiness probe.
 *
 * Always returns HTTP 200 if the Node process is alive — Railway polls
 * this every ~30s, and coupling the status code to upstream health would
 * flap the container on a transient Supabase blip. The JSON payload
 * reports DB reachability for ops + automated checks, and `?readiness=1`
 * returns bounded, non-secret readiness diagnostics without spending LLM
 * tokens or mutating stock.
 *
 * Uses node:http/node:https directly (not globalThis.fetch) to bypass proxy
 * env vars. Node's undici-backed fetch reads HTTP_PROXY/HTTPS_PROXY at
 * resolution time and caches the ProxyAgent globally — clearing
 * process.env per-request is a race condition.
 */
function probeSupabase(url: string, serviceKey: string): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const u = new URL("/rest/v1/lwin_catalog?select=lwin_id&limit=1", url);
    const transport = u.protocol === "http:" ? http : https;
    const req = transport.request(
      {
        hostname: u.hostname,
        // A non-default port lives only in the URL — without it the request
        // goes to 443/80 and the local stack is unreachable.
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: "HEAD",
        headers: {
          apikey: serviceKey,
          Authorization: "Bearer " + serviceKey,
        },
        timeout: PROBE_TIMEOUT_MS,
        // No agent → direct connection, no proxy.
      },
      (res) => {
        res.resume(); // consume response body
        resolve(
          res.statusCode != null &&
            res.statusCode >= 200 &&
            res.statusCode < 300,
        );
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new ProbeTimeoutError());
    });
    req.on("error", reject);
    req.end();
  });
}

function isReadinessQuery(request?: Request): boolean {
  if (!request?.url) return false;
  try {
    return new URL(request.url).searchParams.get("readiness") === "1";
  } catch {
    return false;
  }
}

function resolveReleaseSha(): string | null {
  const candidate = (
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.TERROIR_RELEASE_SHA ||
    process.env.RAILWAY_GIT_COMMIT_SHA ||
    ""
  ).trim();
  return GIT_SHA_RE.test(candidate) ? candidate : null;
}

function resolveAssistantMode(): AssistantMode {
  const raw = (process.env.TERROIR_AGENT_MODEL ?? "").trim();
  if (raw === "guided-demo") return "guided-demo";
  if (raw === "live") return "live";
  // The private demo start path's opt-in; the model still answers only for its allowlisted venues.
  if (process.env.TERROIR_PRIVATE_DEMO_MODEL === "deepseek") return "live";
  return "offline";
}

export async function GET(request?: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  const configured = Boolean(url && serviceKey);

  let db: DbState = "unconfigured";
  let dbReason: DbReason | undefined;

  if (configured) {
    try {
      const ok = await probeSupabase(url, serviceKey);
      db = ok ? "connected" : "error";
      if (!ok) dbReason = "upstream_non_2xx";
    } catch (err) {
      db = "error";
      dbReason = err instanceof ProbeTimeoutError ? "timeout" : "probe_failed";
    }
  }

  const timestamp = new Date().toISOString();

  if (isReadinessQuery(request)) {
    return NextResponse.json(
      {
        status: db === "connected" ? "ok" : "degraded",
        releaseSha: resolveReleaseSha(),
        assistantMode: resolveAssistantMode(),
        database: configured ? "configured" : "unconfigured",
        db,
        ...(dbReason ? { dbReason } : {}),
        timestamp,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Railway sets this automatically for GitHub-triggered deploys. Preserved
  // untouched on the liveness payload for existing staging/preview gates.
  const release = process.env.RAILWAY_GIT_COMMIT_SHA;

  return NextResponse.json(
    {
      status: "ok",
      db,
      ...(dbReason ? { dbReason } : {}),
      ...(release ? { release } : {}),
      timestamp,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
