import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkPilotReadiness,
  main,
  resolveAssistantMode,
  resolveReleaseSha,
  validateEnvShape,
  validateReadinessPayload,
} from "./pilot-readiness.mjs";

const SHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";

const validEnv = (overrides = {}) => ({
  VERCEL_GIT_COMMIT_SHA: SHA,
  NEXT_PUBLIC_SUPABASE_URL: "https://candidate-project.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_secret_value_123456",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_service_role_value_987654",
  NEXT_PUBLIC_APP_URL: "https://pilot-candidate.example.com",
  TERROIR_CLIENT_ADDRESS_HEADER: "x-real-ip",
  TERROIR_AGENT_MODEL: "guided-demo",
  ...overrides,
});

const validReadiness = (overrides = {}) => ({
  status: "ok",
  releaseSha: SHA,
  assistantMode: "guided-demo",
  database: "configured",
  db: "connected",
  timestamp: "2026-12-21T09:00:00.000Z",
  ...overrides,
});

test("resolveReleaseSha prefers VERCEL_GIT_COMMIT_SHA then TERROIR_RELEASE_SHA and rejects unsafe values", () => {
  assert.equal(resolveReleaseSha({ VERCEL_GIT_COMMIT_SHA: SHA, TERROIR_RELEASE_SHA: "b".repeat(40) }), SHA);
  assert.equal(resolveReleaseSha({ TERROIR_RELEASE_SHA: "b".repeat(40) }), "b".repeat(40));
  assert.equal(resolveReleaseSha({ VERCEL_GIT_COMMIT_SHA: "https://leak.example/token" }), null);
  assert.equal(resolveReleaseSha({ TERROIR_RELEASE_SHA: "11111111-2222-4333-8444-555555555555" }), null);
});

test("resolveAssistantMode maps unset/unknown/offline, guided-demo, and live cleanly", () => {
  assert.equal(resolveAssistantMode({}), "offline");
  assert.equal(resolveAssistantMode({ TERROIR_AGENT_MODEL: "offline" }), "offline");
  assert.equal(resolveAssistantMode({ TERROIR_AGENT_MODEL: "unrecognized" }), "offline");
  assert.equal(resolveAssistantMode({ TERROIR_AGENT_MODEL: "guided-demo" }), "guided-demo");
  assert.equal(resolveAssistantMode({ TERROIR_AGENT_MODEL: "live" }), "live");
});

test("validateEnvShape reports a short age secret and any lane fakes switch, by name only", () => {
  assert.equal(validateEnvShape(validEnv({ TERROIR_AGE_COOKIE_SECRET: "s".repeat(32) })).ok, true);
  const report = validateEnvShape(validEnv({ TERROIR_AGE_COOKIE_SECRET: "t".repeat(31), TERROIR_PILOT_FAKES: "off" }));
  assert.deepEqual(report.issues, ["Invalid shape for env var TERROIR_AGE_COOKIE_SECRET", "Invalid shape for env var TERROIR_PILOT_FAKES"]);
  assert.doesNotMatch(JSON.stringify(report), /ttt/);
});

test("validateEnvShape verifies required keys and never prints secret values", () => {
  const env = validEnv();
  const ok = validateEnvShape(env);
  assert.equal(ok.ok, true);
  assert.equal(ok.issues.length, 0);

  const badEnv = validEnv({
    NEXT_PUBLIC_SUPABASE_URL: "https://user:superpass@evil.example",
    SUPABASE_SERVICE_ROLE_KEY: "short-secret",
    NEXT_PUBLIC_APP_URL: "https://app.example/with-path",
  });
  const bad = validateEnvShape(badEnv);
  assert.equal(bad.ok, false);
  const serialized = JSON.stringify(bad);
  for (const secret of [
    "superpass",
    "evil.example",
    "short-secret",
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    env.SUPABASE_SERVICE_ROLE_KEY,
  ]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
});

test("validateEnvShape requires an https app origin", () => {
  assert.equal(validateEnvShape(validEnv()).checks.NEXT_PUBLIC_APP_URL.valid, true);
  for (const value of ["http://pilot-candidate.example.com", "http://127.0.0.1:3140"]) {
    const result = validateEnvShape(validEnv({ NEXT_PUBLIC_APP_URL: value }));
    assert.equal(result.ok, false, value);
    assert.equal(result.checks.NEXT_PUBLIC_APP_URL.valid, false, value);
  }
});

test("validateEnvShape requires one supported client address header", () => {
  for (const value of ["x-real-ip", "X-Forwarded-For", "cf-connecting-ip"]) {
    assert.equal(validateEnvShape(validEnv({ TERROIR_CLIENT_ADDRESS_HEADER: value })).ok, true, value);
  }
  for (const value of [undefined, "", "x-client-ip", "x-real-ip,x-forwarded-for"]) {
    assert.equal(validateEnvShape(validEnv({ TERROIR_CLIENT_ADDRESS_HEADER: value })).ok, false, String(value));
  }
});

test("validateReadinessPayload accepts healthy schema and rejects degraded, mismatched SHA, or unexpected fields", () => {
  assert.equal(
    validateReadinessPayload(validReadiness(), {
      expectedSha: SHA,
      expectedAssistantMode: "guided-demo",
    }).ok,
    true,
  );

  const degraded = validateReadinessPayload(
    validReadiness({ status: "degraded", db: "error", dbReason: "timeout" }),
  );
  assert.equal(degraded.schemaValid, true);
  assert.equal(degraded.ok, false);

  const wrongSha = validateReadinessPayload(validReadiness({ releaseSha: "c".repeat(40) }), {
    expectedSha: SHA,
  });
  assert.equal(wrongSha.ok, false);

  const leakedField = validateReadinessPayload({
    ...validReadiness(),
    supabaseUrl: "https://candidate.supabase.co",
  });
  assert.equal(leakedField.schemaValid, false);
  assert.equal(leakedField.ok, false);
});

test("checkPilotReadiness probes /api/health?readiness=1 and reports full non-secret report", async () => {
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    return new Response(JSON.stringify(validReadiness()), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const report = await checkPilotReadiness({
    env: validEnv(),
    expectedSha: SHA,
    expectedAssistantMode: "guided-demo",
    endpointUrl: "https://pilot-candidate.example.com",
    fetchImpl,
  });

  assert.equal(report.ok, true);
  assert.equal(report.releaseSha, SHA);
  assert.equal(report.assistantMode, "guided-demo");
  assert.deepEqual(fetched, ["https://pilot-candidate.example.com/api/health?readiness=1"]);

  const text = JSON.stringify(report);
  assert.equal(text.includes("sb_secret_service_role_value_987654"), false);
  assert.equal(text.includes("sb_publishable_secret_value_123456"), false);
  assert.equal(text.includes("candidate-project.supabase.co"), false);
});

test("checkPilotReadiness fails cleanly on non-200 readiness endpoint or timeout", async () => {
  const non200 = await checkPilotReadiness({
    env: validEnv(),
    endpointUrl: "https://pilot-candidate.example.com",
    fetchImpl: async () => new Response("unavailable", { status: 503 }),
  });
  assert.equal(non200.ok, false);
  assert.equal(non200.checks.readiness.httpStatus, 503);

  const timedOut = await checkPilotReadiness({
    env: validEnv(),
    endpointUrl: "https://pilot-candidate.example.com",
    fetchImpl: async () => {
      throw new Error("timeout");
    },
  });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.issues.join(" "), /timed out|failed/i);
});

test("main supports --readiness-file and --skip-env for offline artifact verification", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-readiness-"));
  const file = join(dir, "readiness.json");
  try {
    writeFileSync(file, JSON.stringify(validReadiness()));
    const report = await main(
      ["--sha", SHA, "--assistant-mode", "guided-demo", "--readiness-file", file, "--skip-env"],
      { env: {} },
    );
    assert.equal(report.ok, true);
    assert.equal(report.checks.env.skipped, true);
    assert.equal(report.checks.readiness.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
