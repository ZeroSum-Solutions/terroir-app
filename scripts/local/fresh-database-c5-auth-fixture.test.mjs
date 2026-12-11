#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  API_URL,
  BINDING_SCHEMA,
  DB_PORT,
  FIXED_IDS,
  GOAL_ROOT,
  INPUT_SCHEMA,
  MAX_RESPONSE_BYTES,
  NETWORK_NAME,
  POST_CASE_SPECS,
  PRE_CASE_SPECS,
  PROJECT_ID,
  USER_SPECS,
  WORKDIR,
  FixtureError,
  parseInput,
  planAuthReconciliation,
  bufferBoundedResponse,
  validateBinding,
  validateCaseSummaries,
  validateRevocationEvidence,
  validateTransportEvidence,
  withDeadline,
} from "./fresh-database-c5-auth-fixture.mjs";

const NONCE = "a".repeat(64);
const HASH = "b".repeat(64);

function binding() {
  const prefix = `${GOAL_ROOT}/runs/c5-auth-source-test/private/c5-auth-${NONCE}`;
  return {
    execution_nonce: NONCE,
    private_paths: {
      passwords: `${prefix}.passwords.json`,
      publishable_key: `${prefix}.publishable-key`,
      service_role_key: `${prefix}.service-role-key`,
      state: `${prefix}.state.json`,
      state_temp: `${prefix}.state.json.new`,
    },
    schema: BINDING_SCHEMA,
    target: {
      api_url: API_URL,
      c7_receipt_path: `${GOAL_ROOT}/runs/c7-source-test/result.json`,
      c7_receipt_sha256: HASH,
      database_system_identifier: "7505847991884287613",
      db_port: DB_PORT,
      migration_fingerprint_sha256: HASH,
      network_name: NETWORK_NAME,
      project_id: PROJECT_ID,
      restored_binding_sha256: HASH,
      schema_fingerprint_sha256: HASH,
      workdir: WORKDIR,
    },
  };
}

const rowA = {
  approval_id: FIXED_IDS.approvalA,
  business_id: FIXED_IDS.business,
  venue_id: FIXED_IDS.venueA,
  package_id: FIXED_IDS.package,
  wine_name: "C5 Auth Wine",
};
const rowB = { ...rowA, approval_id: FIXED_IDS.approvalB, venue_id: FIXED_IDS.venueB };
const costA = {
  approval_id: FIXED_IDS.approvalA,
  business_id: FIXED_IDS.business,
  venue_id: FIXED_IDS.venueA,
  package_id: FIXED_IDS.package,
  cost_minor: 4250,
  currency: "USD",
  cost_basis: "per_package",
};
const ok = (payload) => ({ payload, status: 200 });
const denied = (status, message) => ({ payload: { code: "42501", message }, status });

function validEvidence() {
  return {
    anon_catalog: denied(401, "permission denied for view pilot_v1_approved_catalog"),
    authenticated_write: denied(403, "permission denied for table venues"),
    cost_catalog: ok([rowA]),
    cost_cost: ok([costA]),
    no_grant_catalog: ok([]),
    no_grant_rpc: denied(403, "STOCK_PERMISSION_DENIED"),
    reader_catalog: ok([rowA]),
    reader_cost: ok([]),
    revoked_catalog: ok([rowA]),
    service_rpc: denied(403, "permission denied for function pilot_commit_receipt"),
    service_write: denied(403, "permission denied for table venues"),
    sibling_catalog: ok([rowB]),
    sibling_cross: ok([]),
  };
}

test("input and controller binding are exact and cannot retarget the retained stack", () => {
  const input = parseInput(Buffer.from(JSON.stringify({
    action: "auth-create",
    binding_path: `${GOAL_ROOT}/runs/c5-auth-source-test/private/c5-auth-${NONCE}.binding.json`,
    schema: INPUT_SCHEMA,
  })));
  assert.equal(input.action, "auth-create");
  assert.equal(validateBinding(binding()).target.api_url, "http://127.0.0.1:58421");
  assert.equal(validateBinding(binding()).target.db_port, 58422);
  assert.throws(() => validateBinding({ ...binding(), target: { ...binding().target, db_port: 58322 } }), /BINDING_TARGET_INVALID/);
  assert.throws(() => validateBinding({ ...binding(), target: { ...binding().target, api_url: "http://127.0.0.1:58321" } }), /BINDING_TARGET_INVALID/);
  assert.throws(() => validateBinding({ ...binding(), private_paths: { ...binding().private_paths, state: "/tmp/state.json" } }), /BINDING_PATH_INVALID/);
  assert.throws(
    () => parseInput(Buffer.from(JSON.stringify({ ...input, service_role_key: "forbidden" }))),
    (error) => error instanceof FixtureError && error.message === "INPUT_FIELDS_INVALID",
  );
});

test("fixed PostgREST evidence requires exact allow, omission, RLS empty, and ACL denial semantics", () => {
  assert.deepEqual(validateTransportEvidence(validEvidence())[0], {
    name: "venue_catalog_allow", outcome: "allowed_rows", row_count: 1, status: 200,
  });
  assert.throws(() => validateTransportEvidence({ ...validEvidence(), anon_catalog: denied(403, "permission denied for view pilot_v1_approved_catalog") }), /ANON_DENY_FAILED/);
  assert.throws(() => validateTransportEvidence({ ...validEvidence(), authenticated_write: denied(401, "permission denied for table venues") }), /AUTHENTICATED_WRITE_DENY_FAILED/);
  assert.throws(() => validateTransportEvidence({ ...validEvidence(), no_grant_catalog: denied(403, "permission denied for view pilot_v1_approved_catalog") }), /NO_GRANT_DENY_FAILED/);
  assert.throws(() => validateTransportEvidence({ ...validEvidence(), reader_catalog: ok([{ ...rowA, cost_minor: 4250 }]) }), /VENUE_CATALOG_ALLOW_FAILED/);
});

test("already-issued token revocation requires both catalog projections to become empty", () => {
  assert.deepEqual(validateRevocationEvidence({ catalog: ok([]), cost: ok([]) }).map(({ name }) => name), POST_CASE_SPECS.map(([name]) => name));
  assert.throws(() => validateRevocationEvidence({ catalog: ok([rowA]), cost: ok([]) }), /ISSUED_TOKEN_REVOCATION_FAILED/);
});

test("request deadlines bound unresolved work and stalled or oversized bodies", async () => {
  await assert.rejects(withDeadline(() => new Promise(() => {}), 10), /REQUEST_TIMEOUT/);
  await assert.rejects(
    bufferBoundedResponse(new Response(new Uint8Array(MAX_RESPONSE_BYTES + 1))),
    /RESPONSE_TOO_LARGE/,
  );
  const stalled = new Response(new ReadableStream({
    start(controller) { controller.enqueue(Uint8Array.of(1)); },
  }));
  await assert.rejects(withDeadline(() => bufferBoundedResponse(stalled), 10), /REQUEST_TIMEOUT/);
});

test("Auth creation recovery adopts only one exact lost acknowledgement at every boundary", () => {
  const users = USER_SPECS.map((spec, index) => ({
    email: spec.email,
    id: `a0000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    role: spec.role,
  }));
  for (let boundary = 0; boundary <= USER_SPECS.length; boundary += 1) {
    const ordinary = planAuthReconciliation(users.slice(0, boundary), users.slice(0, boundary));
    assert.equal(ordinary.filter(({ action }) => action === "verify").length, boundary);
    if (boundary < USER_SPECS.length) {
      const lostAck = planAuthReconciliation(users.slice(0, boundary), users.slice(0, boundary + 1));
      assert.equal(lostAck[boundary].action, "adopt_lost_ack");
      assert.equal(lostAck.filter(({ action }) => action === "adopt_lost_ack").length, 1);
    }
  }
  assert.throws(() => planAuthReconciliation([], users.slice(0, 2)), /AUTH_RECONCILIATION_INVALID/);
  assert.throws(() => planAuthReconciliation(users.slice(0, 1), []), /AUTH_RECONCILIATION_INVALID/);
});

test("case summaries are exact, ordered, unique, and bounded", () => {
  const summaries = validateTransportEvidence(validEvidence());
  assert.deepEqual(summaries.map(({ name }) => name), PRE_CASE_SPECS.map(([name]) => name));
  assert.deepEqual(Object.keys(summaries[0]).sort(), ["name", "outcome", "row_count", "status"]);
  assert.throws(() => validateCaseSummaries(summaries.slice(1), PRE_CASE_SPECS), /CASE_SUMMARIES_INVALID/);
  assert.throws(() => validateCaseSummaries([...summaries, summaries[0]], PRE_CASE_SPECS), /CASE_SUMMARIES_INVALID/);
  assert.throws(() => validateCaseSummaries(summaries.map((item, index) => index === 1 ? { ...item, name: summaries[0].name } : item), PRE_CASE_SPECS), /CASE_SUMMARIES_INVALID/);
});

test("durable state replacement removes the bound temp file at every injected failure boundary", async () => {
  const source = await readFile(new URL("./fresh-database-c5-auth-fixture.mjs", import.meta.url), "utf8");
  const start = source.indexOf("function syncDirectory(");
  const end = source.indexOf("\nfunction validateUsers(", start);
  assert.ok(start > 0 && end > start);
  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const oldBytes = Buffer.from('{"old":true}\n');

  for (const failure of ["write", "file_fsync", "close", "current_validation", "rename", "dir_sync"]) {
    const statePath = "/private/state.json";
    const tempPath = "/private/state.json.new";
    const files = new Map([[statePath, { bytes: Buffer.from(oldBytes), dev: 1, ino: 10, mode: 0o100600, nlink: 1 }]]);
    const descriptors = new Map();
    let nextFd = 20;
    let nextIno = 11;
    let stateStats = 0;
    let closeFailed = false;
    const regular = (entry) => ({
      ...entry,
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
    });
    const context = {
      Buffer,
      FixtureError,
      chmodSync: (path, mode) => { files.get(path).mode = 0o100000 | mode; },
      closeSync: (fd) => {
        const descriptor = descriptors.get(fd);
        if (failure === "close" && descriptor?.path === tempPath && !closeFailed) {
          closeFailed = true;
          throw new Error("close fault");
        }
        descriptors.delete(fd);
      },
      dirname,
      existsSync: (path) => files.has(path),
      fstatSync: (fd) => regular(files.get(descriptors.get(fd).path)),
      fsyncSync: (fd) => {
        const descriptor = descriptors.get(fd);
        if (failure === "file_fsync" && descriptor?.path === tempPath) throw new Error("file fsync fault");
        if (failure === "dir_sync" && descriptor?.path === "/private") throw new Error("dir fsync fault");
      },
      lstatSync: (path) => {
        if (path === statePath && ++stateStats === 2 && failure === "current_validation") throw new Error("validation fault");
        const entry = files.get(path);
        if (!entry) throw new Error("missing");
        return regular(entry);
      },
      openSync: (path, flags) => {
        if (flags === "wx") {
          if (files.has(path)) throw new Error("exists");
          files.set(path, { bytes: Buffer.alloc(0), dev: 1, ino: nextIno++, mode: 0o100600, nlink: 1 });
        }
        const fd = nextFd++;
        descriptors.set(fd, { path });
        return fd;
      },
      readPrivateFile: (path) => Buffer.from(files.get(path).bytes),
      renameSync: (from, to) => {
        if (failure === "rename") throw new Error("rename fault");
        files.set(to, files.get(from));
        files.delete(from);
      },
      sha256,
      unlinkSync: (path) => files.delete(path),
      writeFileSync: (fd, bytes) => {
        if (failure === "write") throw new Error("write fault");
        files.get(descriptors.get(fd).path).bytes = Buffer.from(bytes);
      },
    };
    runInNewContext(`${source.slice(start, end)}\nglobalThis.writer = writePrivateJson;`, context);
    assert.throws(
      () => context.writer(statePath, tempPath, { token: "aaa.bbb.ccc" }, sha256(oldBytes)),
      /STATE_|fault/,
      failure,
    );
    assert.equal(files.has(tempPath), false, failure);
  }
});

test("production module keeps mutation orchestration private and uses Auth plus raw PostgREST only", async () => {
  const source = await readFile(new URL("./fresh-database-c5-auth-fixture.mjs", import.meta.url), "utf8");
  assert.match(source, /admin\.createUser\(/);
  assert.match(source, /auth\.signInWithPassword\(/);
  assert.match(source, /global: \{ \.\.\.\(options\.global \?\? \{\}\), fetch: boundedFetch \}/);
  assert.match(source, /await fetchImpl\(`\$\{API_URL\}\$\{path\}`/);
  assert.doesNotMatch(source, /export async function (authCreate|preRevocation|postRevocation|runFixtureAction)/);
  assert.doesNotMatch(source, /(?:admin|client|supabase)\.from\(/);
  assert.doesNotMatch(source, /58321|58322|\.env|DATABASE_URL/);
  assert.deepEqual(USER_SPECS.map(({ role }) => role), [
    "venue_reader", "cost_reader", "sibling_reader", "no_grant", "revoked_reader",
  ]);
});

test("SQL fixture is PostgreSQL-only, fixed-phase, C7-gated, and namespace-disjoint", async () => {
  const sql = await readFile(new URL("../../supabase/fresh/fixtures/c5-auth.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/^BEGIN;$/gm) ?? []).length, (sql.match(/^COMMIT;$/gm) ?? []).length);
  for (const mode of ["c5_apply", "c5_revoke", "c5_verify"]) assert.match(sql, new RegExp(`\\\\if :${mode}`));
  for (const spec of USER_SPECS) assert.match(sql, new RegExp(spec.email.replace(".", "\\.")));
  for (const prefix of ["c510", "c520", "c530", "c540", "c550", "c560", "c561", "c562", "c563", "c564"]) {
    assert.match(sql, new RegExp(`${prefix}0000-0000-4000-8000-000000000001`));
  }
  assert.match(sql, /C5_AUTH_REQUIRES_PASSED_C7_RESTORE/);
  assert.match(sql, /C5_AUTH_C7_SENTINELS_CHANGED/);
  assert.match(sql, /DELETE FROM public\.memberships/);
  assert.match(sql, /DELETE FROM public\.restaurants/);
  assert.match(sql, /SET revoked_at=clock_timestamp\(\),revoked_by_actor_id=/);
  assert.doesNotMatch(sql, /58321|58322|service_role|\.env|https?:\/\//);
  assert.doesNotMatch(sql, /INSERT INTO[^;]*'c7|UPDATE[^;]*'c7|DELETE FROM[^;]*'c7/is);
  assert.doesNotMatch(sql, /f153/i);
});
