import { z } from "zod";

import { AGENT_READ_PATHS, type AgentRequest } from "./read-commands";

/**
 * HTTP client the CLI and MCP server use to read the local pilot app as the
 * agent viewer. It signs in through the same cookie session route the browser
 * uses and keeps the cookie in memory only.
 *
 * Fixed limits: the app must be the local candidate origin, only GET requests
 * to AGENT_READ_PATHS leave this client, redirects are refused, every request
 * times out, every body is size-capped before parsing, concurrent sign-ins are
 * deduplicated, rotated Set-Cookie headers are applied on GETs, and each new
 * session is verified to hold zero write capabilities before serving results.
 */

export const LOCAL_APP_ORIGIN = "http://127.0.0.1:3140";
const TIMEOUT_MS = 15_000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export const agentCredentialsSchema = z.object({
  kind: z.literal("terroir-agent-viewer"),
  origin: z.literal(LOCAL_APP_ORIGIN),
  email: z.string().email().max(320),
  password: z.string().min(1).max(1024),
}).strict();
export type AgentCredentials = z.infer<typeof agentCredentialsSchema>;

export class AgentClientError extends Error {}

export type AppResponse = { status: number; body: unknown };

const readOnlyWorkspacesSchema = z.object({
  contexts: z.array(z.object({
    capabilities: z.record(z.string(), z.boolean()),
  })),
});

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await cancelBody(response);
    throw new AgentClientError("The app response is too large.");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new AgentClientError("The app response is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseBody(text: string): unknown {
  if (text.length === 0) return null;
  try { return JSON.parse(text); } catch { return { message: "The app answered with something other than JSON." }; }
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Applies Set-Cookie headers onto an existing cookie jar, dropping cleared/expired entries. */
export function applySetCookies(
  target: Map<string, string>,
  setCookies: string[],
  nowMs = Date.now(),
): Map<string, string> {
  for (const header of setCookies) {
    const parts = header.split(";");
    const first = parts[0] ?? "";
    const at = first.indexOf("=");
    if (at <= 0) continue;
    const name = first.slice(0, at).trim();
    const value = first.slice(at + 1).trim();
    if (name.length === 0 || CONTROL_CHARS.test(name) || CONTROL_CHARS.test(value)) continue;
    let expired = value === "";
    for (const rawAttr of parts.slice(1)) {
      const attr = rawAttr.trim();
      const maxAge = attr.match(/^max-age\s*=\s*(-?\d+)$/i);
      if (maxAge && Number(maxAge[1]) <= 0) { expired = true; break; }
      const expires = attr.match(/^expires\s*=\s*(.+)$/i);
      if (expires) {
        const ts = Date.parse(expires[1]);
        if (!Number.isNaN(ts) && ts <= nowMs) { expired = true; break; }
      }
    }
    if (expired) target.delete(name);
    else target.set(name, value);
  }
  return target;
}

/** name=value pairs from Set-Cookie headers; attributes are dropped. */
export function cookiePairs(setCookies: string[], nowMs = Date.now()): Map<string, string> {
  return applySetCookies(new Map<string, string>(), setCookies, nowMs);
}

function combineSignals(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

export function createAgentAppClient(credentials: AgentCredentials, fetchImpl: typeof fetch = fetch) {
  const parsed = agentCredentialsSchema.parse(credentials);
  let cookies = new Map<string, string>();
  let sessionEpoch = 0;
  let inFlightSignIn: Promise<void> | null = null;

  const send = (path: string, init: RequestInit, signal?: AbortSignal) => fetchImpl(new URL(path, parsed.origin), {
    ...init, redirect: "manual", signal: combineSignals(signal),
  });

  const cookieHeader = (jar: Map<string, string> = cookies) =>
    [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  async function verifyReadOnlySession(candidateCookies: Map<string, string>): Promise<void> {
    const response = await send("/api/pilot/workspaces", {
      method: "GET",
      headers: { Cookie: cookieHeader(candidateCookies) },
    });
    if (response.status >= 300 && response.status < 400) {
      await cancelBody(response);
      throw new AgentClientError("The app answered with a redirect, which this client does not follow.");
    }
    applySetCookies(candidateCookies, response.headers.getSetCookie());
    const body = parseBody(await readCapped(response));
    if (response.status !== 200) {
      throw new AgentClientError(`Unable to verify agent viewer permissions (${response.status}).`);
    }
    const checked = readOnlyWorkspacesSchema.safeParse(body);
    if (!checked.success) {
      throw new AgentClientError("Unable to verify agent viewer permissions.");
    }
    const hasWrite = checked.data.contexts.some((ctx) => Object.values(ctx.capabilities).some(Boolean));
    if (hasWrite) {
      throw new AgentClientError("Refused: configured credentials hold write capabilities. Use a view-only agent actor.");
    }
  }

  async function performSignIn(): Promise<void> {
    const response = await send("/api/pilot/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: parsed.origin },
      body: JSON.stringify({ email: parsed.email, password: parsed.password }),
    });
    if (response.status >= 300 && response.status < 400) {
      await cancelBody(response);
      throw new AgentClientError("The app answered with a redirect, which this client does not follow.");
    }
    await readCapped(response);
    if (response.status !== 200) {
      throw new AgentClientError(response.status === 401
        ? "The agent viewer sign-in was refused. Check the credentials file."
        : `The app refused the sign-in (${response.status}).`);
    }
    const nextCookies = cookiePairs(response.headers.getSetCookie());
    if (nextCookies.size === 0) throw new AgentClientError("The app signed in without a session cookie.");
    await verifyReadOnlySession(nextCookies);
    cookies = nextCookies;
    sessionEpoch += 1;
  }

  async function ensureSession(failedEpoch?: number, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) throw new Error("Request aborted.");
    if (failedEpoch !== undefined && sessionEpoch > failedEpoch && cookies.size > 0) {
      return sessionEpoch;
    }
    if (failedEpoch === undefined && cookies.size > 0 && inFlightSignIn === null) {
      return sessionEpoch;
    }
    if (!inFlightSignIn) {
      const pending = performSignIn().catch((error: unknown) => {
        cookies = new Map<string, string>();
        throw error;
      }).finally(() => {
        if (inFlightSignIn === pending) inFlightSignIn = null;
      });
      inFlightSignIn = pending;
    }
    await inFlightSignIn;
    if (signal?.aborted) throw new Error("Request aborted.");
    return sessionEpoch;
  }

  async function getOnce(request: AgentRequest, epoch: number, signal?: AbortSignal): Promise<AppResponse> {
    const url = new URL(request.path, parsed.origin);
    for (const [key, value] of request.params) url.searchParams.append(key, value);
    const response = await send(`${url.pathname}${url.search}`, {
      method: "GET",
      headers: { Cookie: cookieHeader() },
    }, signal);
    if (response.status >= 300 && response.status < 400) {
      await cancelBody(response);
      throw new AgentClientError("The app answered with a redirect, which this client does not follow.");
    }
    // Only apply cookie updates to the originating session generation, never from a stale 401.
    if (epoch === sessionEpoch && response.status !== 401) {
      applySetCookies(cookies, response.headers.getSetCookie());
    }
    const body = parseBody(await readCapped(response));
    return { status: response.status, body };
  }

  return {
    async get(request: AgentRequest, signal?: AbortSignal): Promise<AppResponse> {
      if (!(AGENT_READ_PATHS as readonly string[]).includes(request.path)) {
        throw new AgentClientError(`Path is not on the agent read list: ${request.path}`);
      }
      const epoch = await ensureSession(undefined, signal);
      const first = await getOnce(request, epoch, signal);
      if (first.status !== 401) return first;
      const nextEpoch = await ensureSession(epoch, signal);
      return getOnce(request, nextEpoch, signal);
    },
  };
}

export type AgentAppClient = ReturnType<typeof createAgentAppClient>;
