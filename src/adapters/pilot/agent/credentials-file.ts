import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { agentCredentialsSchema, type AgentCredentials } from "./app-client";

export const DEFAULT_CREDENTIALS_PATH = join(homedir(), ".cache", "terroir-rebuild", "agent-viewer.json");
export const MAX_CREDENTIALS_BYTES = 16_384;

/** Replaces the current user's home directory prefix with `~` for safe error output. */
export function redactCredentialsPath(path: string): string {
  const home = homedir();
  if (home.length > 0 && (path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`))) {
    return `~${path.slice(home.length)}`;
  }
  return path;
}

/**
 * Reads the agent viewer's credentials. Opens once with O_NOFOLLOW (blocking
 * symlinks and TOCTOU swaps), verifies regular-file ownership, exact mode 0600
 * and bounded size on the open descriptor, and redacts the home directory in
 * any thrown message so OS usernames do not leak over MCP.
 */
export function readAgentCredentials(
  path = process.env.TERROIR_AGENT_CREDENTIALS?.trim() || DEFAULT_CREDENTIALS_PATH,
): AgentCredentials {
  const shown = redactCredentialsPath(path);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ELOOP") {
      throw new Error(`Agent credentials must not be a symlink: ${shown}`);
    }
    if (code === "ENOENT") {
      throw new Error(`No agent credentials at ${shown}. Create the local agent viewer first (docs/runbooks/agent-mcp.md).`);
    }
    throw new Error(`Agent credentials could not be opened: ${shown}`);
  }

  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Agent credentials path is not a file: ${shown}`);
    if ((stat.mode & 0o777) !== 0o600) throw new Error(`Agent credentials must be mode 0600: ${shown}`);
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
      throw new Error(`Agent credentials must belong to the current user: ${shown}`);
    }
    if (stat.size > MAX_CREDENTIALS_BYTES) {
      throw new Error(`Agent credentials file is too large: ${shown}`);
    }
    try {
      text = readFileSync(fd, "utf8");
    } catch {
      throw new Error(`Agent credentials could not be read: ${shown}`);
    }
  } finally {
    closeSync(fd);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Agent credentials are not valid JSON: ${shown}`);
  }
  const parsed = agentCredentialsSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Agent credentials have the wrong shape: ${shown}`);
  return parsed.data;
}
