import { z } from "zod";

const EARLIEST = Date.parse("2000-01-01T00:00:00Z");

/** The end of an older window, from `?until=`. No value means the latest days. */
export function readPosUntil(request: Request, now = Date.now()): { kind: "ok"; until: string | null } | { kind: "invalid" } {
  const values = new URL(request.url).searchParams.getAll("until");
  if (!values.length) return { kind: "ok", until: null };
  const parsed = z.string().datetime({ offset: true }).safeParse(values[0]);
  const at = parsed.success ? Date.parse(parsed.data) : Number.NaN;
  if (values.length > 1 || !(at >= EARLIEST && at <= now)) return { kind: "invalid" };
  return { kind: "ok", until: new Date(at).toISOString() };
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
/**
 * The made-up sales file tools are for the keyless demo on a local database. Both must hold, so a
 * restaurant's own site never shows them.
 */
export function posTestFilesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.TERROIR_AGENT_MODEL?.trim() !== "guided-demo") return false;
  try { return LOCAL_HOSTS.has(new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname); } catch { return false; }
}
