#!/usr/bin/env node
/**
 * Standalone pilot release readiness preflight.
 * Validates release SHA, required env shape (never printing secret values),
 * assistant mode, and `/api/health?readiness=1` response schema.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const ASSISTANT_MODES = new Set(["offline", "guided-demo", "live"]);
const DB_STATES = new Set(["connected", "error", "unconfigured"]);
const DB_REASONS = new Set(["upstream_non_2xx", "timeout", "probe_failed"]);
const READINESS_KEYS = new Set([
  "status", "releaseSha", "assistantMode", "database", "db", "dbReason", "timestamp",
]);
const GIT_SHA_RE = /^[a-f0-9]{7,40}$/i;
const COOKIE_NAME_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const CLIENT_ADDRESS_HEADERS = new Set(["x-real-ip", "x-forwarded-for", "cf-connecting-ip"]);
const OPAQUE_KEY_RE = /^\S{16,}$/;

export function isValidGitSha(value) {
  return typeof value === "string" && GIT_SHA_RE.test(value.trim());
}

export function resolveReleaseSha(env = process.env) {
  const raw = (
    env.VERCEL_GIT_COMMIT_SHA ||
    env.TERROIR_RELEASE_SHA ||
    env.RAILWAY_GIT_COMMIT_SHA ||
    ""
  ).trim();
  return isValidGitSha(raw) ? raw : null;
}

export function resolveAssistantMode(env = process.env) {
  const raw = String(env.TERROIR_AGENT_MODEL ?? "").trim();
  if (raw === "guided-demo") return "guided-demo";
  if (raw === "live") return "live";
  return "offline";
}

function isSafeHttpUrl(raw, { originOnly = false } = {}) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  let u;
  try { u = new URL(raw.trim()); } catch { return false; }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return false;
  if (originOnly && (u.search || u.hash || !["", "/"].includes(u.pathname))) return false;
  return true;
}

export function validateEnvShape(env = process.env) {
  const checks = {};
  const issues = [];
  const rules = [
    ["NEXT_PUBLIC_SUPABASE_URL", (v) => isSafeHttpUrl(v), true],
    ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", (v) => OPAQUE_KEY_RE.test(v), true],
    ["SUPABASE_SERVICE_ROLE_KEY", (v) => OPAQUE_KEY_RE.test(v), true],
    // A production build refuses every write without an https origin (src/lib/auth/redirects.ts).
    ["NEXT_PUBLIC_APP_URL", (v) => isSafeHttpUrl(v, { originOnly: true }) && new URL(v.trim()).protocol === "https:", true],
    // Unset, every visitor shares one sign-in allowance (src/lib/auth/client-address.ts).
    ["TERROIR_CLIENT_ADDRESS_HEADER", (v) => CLIENT_ADDRESS_HEADERS.has(v.toLowerCase()), true],
    ["NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", (v) => COOKIE_NAME_RE.test(v), false],
    // Unset, visitors can't answer the age question and see no wine pages (src/lib/pilot/age-cookie.ts).
    ["TERROIR_AGE_COOKIE_SECRET", (v) => v.length >= 32, false],
    // Made-up data has no place on a hosted server, whatever the value (src/lib/pilot/fakes.ts).
    ["TERROIR_PILOT_FAKES", () => false, false],
  ];
  for (const [name, validate, required] of rules) {
    const raw = env[name];
    const present = typeof raw === "string" && raw.trim().length > 0;
    if (!present) {
      checks[name] = { present: false, valid: !required };
      if (required) issues.push(`Missing required env var ${name}`);
      continue;
    }
    const valid = validate(raw.trim());
    checks[name] = { present: true, valid };
    if (!valid) issues.push(`Invalid shape for env var ${name}`);
  }
  return { ok: issues.length === 0, checks, issues };
}

export function validateReadinessPayload(
  payload,
  { expectedSha = null, expectedAssistantMode = null } = {},
) {
  const issues = [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, schemaValid: false, issues: ["Readiness payload must be a JSON object"] };
  }
  for (const key of Object.keys(payload)) {
    if (!READINESS_KEYS.has(key)) issues.push(`Unexpected readiness field: ${key}`);
  }
  if (payload.status !== "ok" && payload.status !== "degraded") issues.push("Invalid readiness status");
  if (payload.releaseSha !== null && !isValidGitSha(payload.releaseSha)) issues.push("Invalid readiness releaseSha");
  if (!ASSISTANT_MODES.has(payload.assistantMode)) issues.push("Invalid readiness assistantMode");
  if (payload.database !== "configured" && payload.database !== "unconfigured") issues.push("Invalid readiness database field");
  if (!DB_STATES.has(payload.db)) issues.push("Invalid readiness db state");
  if (payload.dbReason !== undefined && !DB_REASONS.has(payload.dbReason)) issues.push("Invalid readiness dbReason");
  if (typeof payload.timestamp !== "string" || Number.isNaN(Date.parse(payload.timestamp))) {
    issues.push("Invalid readiness timestamp");
  }

  const schemaValid = issues.length === 0;
  if (payload.status !== "ok") issues.push("Readiness status is degraded");
  if (payload.database !== "configured" || payload.db !== "connected") {
    issues.push("Readiness database is not connected");
  }
  if (
    expectedSha &&
    (typeof payload.releaseSha !== "string" || payload.releaseSha.toLowerCase() !== expectedSha.toLowerCase())
  ) {
    issues.push("Readiness releaseSha does not match expected commit");
  }
  if (expectedAssistantMode && payload.assistantMode !== expectedAssistantMode) {
    issues.push(`Readiness assistantMode (${payload.assistantMode}) does not match expected (${expectedAssistantMode})`);
  }
  return { ok: issues.length === 0, schemaValid, issues };
}

export async function probeReadinessEndpoint(
  baseUrl,
  { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {},
) {
  if (!isSafeHttpUrl(baseUrl, { originOnly: true })) {
    return { ok: false, httpStatus: null, issues: ["Invalid readiness base URL"] };
  }
  const target = new URL("/api/health?readiness=1", baseUrl.trim()).href;
  try {
    const res = await fetchImpl(target, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 200) {
      return { ok: false, httpStatus: res.status, issues: [`Readiness endpoint returned HTTP ${res.status}`] };
    }
    return { ok: true, httpStatus: 200, payload: await res.json(), issues: [] };
  } catch {
    return { ok: false, httpStatus: null, issues: ["Readiness endpoint request failed or timed out"] };
  }
}

export async function checkPilotReadiness({
  env = process.env,
  expectedSha = null,
  expectedAssistantMode = null,
  skipEnv = false,
  readinessPayload = undefined,
  endpointUrl = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
} = {}) {
  const issues = [];
  const envSha = resolveReleaseSha(env);
  const effectiveSha = expectedSha?.trim() || envSha;
  const releaseShaCheck = { ok: true, releaseSha: effectiveSha };

  if (!isValidGitSha(effectiveSha)) {
    releaseShaCheck.ok = false;
    issues.push("Missing or invalid release SHA");
  } else if (expectedSha && envSha && expectedSha.trim().toLowerCase() !== envSha.toLowerCase()) {
    releaseShaCheck.ok = false;
    issues.push("Environment release SHA does not match --sha");
  }

  const assistantMode = resolveAssistantMode(env);
  const assistantCheck = { ok: true, mode: assistantMode };
  if (expectedAssistantMode && !ASSISTANT_MODES.has(expectedAssistantMode)) {
    assistantCheck.ok = false;
    issues.push("Unsupported expected assistant mode");
  } else if (expectedAssistantMode && !endpointUrl && readinessPayload === undefined && assistantMode !== expectedAssistantMode) {
    assistantCheck.ok = false;
    issues.push(`Assistant mode (${assistantMode}) does not match expected (${expectedAssistantMode})`);
  }

  const envCheck = skipEnv ? { ok: true, skipped: true, checks: {}, issues: [] } : validateEnvShape(env);
  issues.push(...envCheck.issues);

  let readinessCheck = { ok: true, skipped: true, issues: [] };
  let payload = readinessPayload;
  if (endpointUrl) {
    const probed = await probeReadinessEndpoint(endpointUrl, { fetchImpl, timeoutMs });
    if (!probed.ok) {
      readinessCheck = { ok: false, skipped: false, httpStatus: probed.httpStatus, issues: probed.issues };
      issues.push(...probed.issues);
    } else {
      payload = probed.payload;
    }
  }
  if (payload !== undefined) {
    const validated = validateReadinessPayload(payload, {
      expectedSha: isValidGitSha(effectiveSha) ? effectiveSha : null,
      expectedAssistantMode,
    });
    readinessCheck = { ...validated, skipped: false };
    issues.push(...validated.issues);
  }

  return {
    ok: issues.length === 0,
    releaseSha: isValidGitSha(effectiveSha) ? effectiveSha : null,
    assistantMode,
    checks: { releaseSha: releaseShaCheck, env: envCheck, assistantMode: assistantCheck, readiness: readinessCheck },
    issues,
  };
}

export function parseArgs(args) {
  const opts = { expectedSha: null, endpointUrl: null, readinessFile: null, expectedAssistantMode: null, skipEnv: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--skip-env") opts.skipEnv = true;
    else if (flag === "--sha" && args[i + 1]) opts.expectedSha = args[++i];
    else if (flag === "--url" && args[i + 1]) opts.endpointUrl = args[++i];
    else if (flag === "--readiness-file" && args[i + 1]) opts.readinessFile = args[++i];
    else if (flag === "--assistant-mode" && args[i + 1]) opts.expectedAssistantMode = args[++i];
    else throw new Error("Usage: pilot-readiness.mjs [--sha <sha>] [--url <origin>] [--readiness-file <path>] [--assistant-mode <mode>] [--skip-env]");
  }
  return opts;
}

export async function main(args = process.argv.slice(2), deps = {}) {
  const opts = parseArgs(args);
  const readinessPayload = opts.readinessFile ? JSON.parse(readFileSync(opts.readinessFile, "utf8")) : undefined;
  return checkPilotReadiness({
    env: deps.env ?? process.env,
    expectedSha: opts.expectedSha,
    endpointUrl: opts.endpointUrl,
    readinessPayload,
    expectedAssistantMode: opts.expectedAssistantMode,
    skipEnv: opts.skipEnv,
    fetchImpl: deps.fetchImpl ?? globalThis.fetch,
    timeoutMs: deps.timeoutMs ?? 5000,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.ok ? 0 : 1;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : "Pilot readiness check failed");
      process.exitCode = 1;
    });
}
