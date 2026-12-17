import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { agentCredentialsSchema, type AgentCredentials } from "./app-client";

export const DEFAULT_CREDENTIALS_PATH = join(homedir(), ".cache", "terroir-rebuild", "agent-viewer.json");

/**
 * Reads the agent viewer's credentials. The file must belong to this user and
 * be readable by nobody else (mode 0600), because it holds a password.
 */
export function readAgentCredentials(path = process.env.TERROIR_AGENT_CREDENTIALS ?? DEFAULT_CREDENTIALS_PATH): AgentCredentials {
  let stat;
  try { stat = statSync(path); } catch {
    throw new Error(`No agent credentials at ${path}. Create the local agent viewer first (docs/runbooks/agent-mcp.md).`);
  }
  if (!stat.isFile()) throw new Error(`Agent credentials path is not a file: ${path}`);
  if ((stat.mode & 0o077) !== 0) throw new Error(`Agent credentials must be mode 0600: ${path}`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new Error(`Agent credentials must belong to the current user: ${path}`);
  }
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, "utf8")); } catch {
    throw new Error(`Agent credentials are not valid JSON: ${path}`);
  }
  const parsed = agentCredentialsSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Agent credentials have the wrong shape: ${path}`);
  return parsed.data;
}
