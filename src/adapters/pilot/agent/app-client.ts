import { z } from "zod";

import { AGENT_READ_PATHS, type AgentRequest } from "./read-commands";

/**
 * HTTP client the CLI and MCP server use to read the local pilot app as the
 * agent viewer. It signs in through the same cookie session route the browser
 * uses and keeps the cookie in memory only.
 *
 * Fixed limits: the app must be the local candidate origin, only GET requests
 * to AGENT_READ_PATHS leave this client, redirects are refused, every request
 * times out and every body is size-capped before it is parsed.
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

async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new AgentClientError("The app response is too large.");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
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

/** name=value pairs from Set-Cookie headers; attributes are dropped. */
export function cookiePairs(setCookies: string[]): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const header of setCookies) {
    const first = header.split(";", 1)[0] ?? "";
    const at = first.indexOf("=");
    if (at <= 0) continue;
    const name = first.slice(0, at).trim();
    const value = first.slice(at + 1).trim();
    if (value === "" || /max-age=0\b/i.test(header)) pairs.delete(name);
    else pairs.set(name, value);
  }
  return pairs;
}

export function createAgentAppClient(credentials: AgentCredentials, fetchImpl: typeof fetch = fetch) {
  const parsed = agentCredentialsSchema.parse(credentials);
  let cookies = new Map<string, string>();

  const send = (path: string, init: RequestInit) => fetchImpl(new URL(path, parsed.origin), {
    ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  async function signIn(): Promise<void> {
    const response = await send("/api/pilot/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: parsed.origin },
      body: JSON.stringify({ email: parsed.email, password: parsed.password }),
    });
    await readCapped(response);
    if (response.status !== 200) {
      throw new AgentClientError(response.status === 401
        ? "The agent viewer sign-in was refused. Check the credentials file."
        : `The app refused the sign-in (${response.status}).`);
    }
    cookies = cookiePairs(response.headers.getSetCookie());
    if (cookies.size === 0) throw new AgentClientError("The app signed in without a session cookie.");
  }

  async function getOnce(request: AgentRequest): Promise<AppResponse> {
    const url = new URL(request.path, parsed.origin);
    for (const [key, value] of request.params) url.searchParams.append(key, value);
    const response = await send(`${url.pathname}${url.search}`, {
      method: "GET",
      headers: { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") },
    });
    const body = parseBody(await readCapped(response));
    if (response.status >= 300 && response.status < 400) {
      throw new AgentClientError("The app answered with a redirect, which this client does not follow.");
    }
    return { status: response.status, body };
  }

  return {
    async get(request: AgentRequest): Promise<AppResponse> {
      if (!(AGENT_READ_PATHS as readonly string[]).includes(request.path)) {
        throw new AgentClientError(`Path is not on the agent read list: ${request.path}`);
      }
      if (cookies.size === 0) await signIn();
      const first = await getOnce(request);
      if (first.status !== 401) return first;
      await signIn();
      return getOnce(request);
    },
  };
}

export type AgentAppClient = ReturnType<typeof createAgentAppClient>;
