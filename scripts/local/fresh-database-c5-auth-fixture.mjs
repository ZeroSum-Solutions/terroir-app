#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

export const INPUT_SCHEMA = "terroir-c5-auth-fixture-input-v1";
export const BINDING_SCHEMA = "terroir-c5-auth-controller-binding-v1";
export const STATE_SCHEMA = "terroir-c5-auth-private-state-v2";
export const RESULT_SCHEMA = "terroir-c5-auth-fixture-result-v2";
export const API_URL = "http://127.0.0.1:58421";
export const DB_PORT = 58422;
export const PROJECT_ID = "terroir-rebuild-restore-20260908-c7";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url.split("?")[0])), "../..");
export const WORKDIR = resolve(REPO_ROOT, ".tmp/fresh-db-restore-20260908-c7");
export const NETWORK_NAME = "terroir-rebuild-restore-20260908-c7-loopback";
export const GOAL_ROOT = resolve(homedir(), ".terroir-local/fresh-database");
export const MAX_STDIN_BYTES = 8 * 1024;
export const REQUEST_TIMEOUT_MS = 10_000;
export const MAX_RESPONSE_BYTES = 256 * 1024;

export const USER_SPECS = Object.freeze([
  Object.freeze({ role: "venue_reader", email: "c5-venue-reader@terroir.test" }),
  Object.freeze({ role: "cost_reader", email: "c5-cost-reader@terroir.test" }),
  Object.freeze({ role: "sibling_reader", email: "c5-sibling-reader@terroir.test" }),
  Object.freeze({ role: "no_grant", email: "c5-no-grant@terroir.test" }),
  Object.freeze({ role: "revoked_reader", email: "c5-revoked-reader@terroir.test" }),
]);

export const FIXED_IDS = Object.freeze({
  business: "c5300000-0000-4000-8000-000000000001",
  venueA: "c5400000-0000-4000-8000-000000000001",
  venueB: "c5400000-0000-4000-8000-000000000002",
  approvalA: "c5640000-0000-4000-8000-000000000001",
  approvalB: "c5640000-0000-4000-8000-000000000002",
  package: "c5630000-0000-4000-8000-000000000001",
  forbiddenVenue: "c5990000-0000-4000-8000-000000000001",
});

const ACTIONS = new Set(["auth-create", "pre-revocation", "post-revocation"]);
const HASH_FIELDS = [
  "schema_fingerprint_sha256",
  "migration_fingerprint_sha256",
  "c7_receipt_sha256",
  "restored_binding_sha256",
];

export class FixtureError extends Error {}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function withDeadline(task, timeoutMs = REQUEST_TIMEOUT_MS, onTimeout = () => {}) {
  if (typeof task !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new FixtureError("REQUEST_BOUND_INVALID");
  }
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        onTimeout();
      } finally {
        reject(new FixtureError("REQUEST_TIMEOUT"));
      }
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(task), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function bufferBoundedResponse(response, maxBytes = MAX_RESPONSE_BYTES) {
  if (!(response instanceof Response) || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new FixtureError("RESPONSE_INVALID");
  }
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && (!/^[0-9]+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) {
    throw new FixtureError("RESPONSE_TOO_LARGE");
  }
  if (response.body === null) {
    return new Response(null, { headers: response.headers, status: response.status, statusText: response.statusText });
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new FixtureError("RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(bytes, { headers: response.headers, status: response.status, statusText: response.statusText });
}

function boundedFetch(input, init = {}) {
  const controller = new AbortController();
  const callerSignal = init.signal;
  const abortFromCaller = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) abortFromCaller();
  else callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  return withDeadline(
    async () => bufferBoundedResponse(await globalThis.fetch(input, { ...init, signal: controller.signal })),
    REQUEST_TIMEOUT_MS,
    () => controller.abort(),
  ).finally(() => callerSignal?.removeEventListener("abort", abortFromCaller));
}

function exactKeys(value, keys, code) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new FixtureError(code);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new FixtureError(code);
  }
  return value;
}

function exactUuid(value, code) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw new FixtureError(code);
  }
  return value;
}

function exactHash(value, code) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw new FixtureError(code);
  return value;
}

export function parseInput(raw) {
  if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > MAX_STDIN_BYTES) throw new FixtureError("INPUT_INVALID");
  let value;
  try {
    value = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new FixtureError("INPUT_INVALID");
  }
  exactKeys(value, ["action", "binding_path", "schema"], "INPUT_FIELDS_INVALID");
  if (value.schema !== INPUT_SCHEMA || !ACTIONS.has(value.action) || typeof value.binding_path !== "string" || !value.binding_path.startsWith("/")) {
    throw new FixtureError("INPUT_INVALID");
  }
  return value;
}

export function validateBinding(value) {
  const binding = exactKeys(value, ["execution_nonce", "private_paths", "schema", "target"], "BINDING_FIELDS_INVALID");
  if (binding.schema !== BINDING_SCHEMA || typeof binding.execution_nonce !== "string" || !/^[0-9a-f]{64}$/.test(binding.execution_nonce)) {
    throw new FixtureError("BINDING_INVALID");
  }
  const target = exactKeys(binding.target, [
    "api_url", "c7_receipt_path", "c7_receipt_sha256", "database_system_identifier", "db_port",
    "migration_fingerprint_sha256", "network_name", "project_id", "restored_binding_sha256",
    "schema_fingerprint_sha256", "workdir",
  ], "BINDING_TARGET_FIELDS_INVALID");
  if (
    target.api_url !== API_URL
    || target.db_port !== DB_PORT
    || target.project_id !== PROJECT_ID
    || target.workdir !== WORKDIR
    || target.network_name !== NETWORK_NAME
    || typeof target.database_system_identifier !== "string"
    || !/^[0-9]{10,30}$/.test(target.database_system_identifier)
  ) throw new FixtureError("BINDING_TARGET_INVALID");
  for (const field of HASH_FIELDS) exactHash(target[field], "BINDING_TARGET_INVALID");
  if (
    typeof target.c7_receipt_path !== "string"
    || resolve(target.c7_receipt_path) !== target.c7_receipt_path
    || relative(GOAL_ROOT, target.c7_receipt_path).startsWith("..")
  ) {
    throw new FixtureError("BINDING_TARGET_INVALID");
  }

  const paths = exactKeys(binding.private_paths, ["passwords", "publishable_key", "service_role_key", "state", "state_temp"], "BINDING_PATH_FIELDS_INVALID");
  const expectedSuffixes = {
    passwords: `.passwords.json`,
    publishable_key: `.publishable-key`,
    service_role_key: `.service-role-key`,
    state: `.state.json`,
    state_temp: `.state.json.new`,
  };
  const parents = new Set();
  for (const [key, suffix] of Object.entries(expectedSuffixes)) {
    if (typeof paths[key] !== "string" || !paths[key].startsWith("/") || basename(paths[key]) !== `c5-auth-${binding.execution_nonce}${suffix}`) {
      throw new FixtureError("BINDING_PATH_INVALID");
    }
    parents.add(dirname(paths[key]));
  }
  if (parents.size !== 1) throw new FixtureError("BINDING_PATH_INVALID");
  const privateDir = [...parents][0];
  const privateRelative = relative(GOAL_ROOT, privateDir);
  if (!/^runs\/[a-z0-9][a-z0-9._-]{0,127}\/private$/.test(privateRelative) || resolve(privateDir) !== privateDir) {
    throw new FixtureError("BINDING_PATH_INVALID");
  }
  return binding;
}

function assertPrivateDirectory(path) {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(path) !== resolve(path) || (info.mode & 0o077) !== 0) {
    throw new FixtureError("PRIVATE_DIRECTORY_INVALID");
  }
}

function readPrivateFile(path, maxBytes, code) {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new FixtureError(code);
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (info.mode & 0o077) !== 0 || info.size === 0 || info.size > maxBytes || realpathSync(path) !== resolve(path)) {
    throw new FixtureError(code);
  }
  return readFileSync(path);
}

function assertBoundFile(path, expectedSha256) {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new FixtureError("C7_RECEIPT_INVALID");
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size === 0 || info.size > 4 * 1024 * 1024 || realpathSync(path) !== resolve(path)) {
    throw new FixtureError("C7_RECEIPT_INVALID");
  }
  if (sha256(readFileSync(path)) !== expectedSha256) throw new FixtureError("C7_RECEIPT_INVALID");
}

function readSecret(path, code) {
  const value = readPrivateFile(path, 16 * 1024, code).toString("utf8").trim();
  if (value.length < 32 || /\s/.test(value)) throw new FixtureError(code);
  return value;
}

function validatePasswords(value) {
  const passwords = exactKeys(value, USER_SPECS.map(({ role }) => role), "PASSWORDS_INVALID");
  for (const spec of USER_SPECS) {
    const password = passwords[spec.role];
    if (typeof password !== "string" || password.length < 16 || password.length > 128 || /[\u0000-\u001f\u007f]/.test(password)) {
      throw new FixtureError("PASSWORDS_INVALID");
    }
  }
  if (new Set(Object.values(passwords)).size !== USER_SPECS.length) throw new FixtureError("PASSWORDS_INVALID");
  return passwords;
}

function readPasswords(path) {
  let value;
  try {
    value = JSON.parse(readPrivateFile(path, 16 * 1024, "PASSWORDS_INVALID").toString("utf8"));
  } catch (error) {
    if (error instanceof FixtureError) throw error;
    throw new FixtureError("PASSWORDS_INVALID");
  }
  return validatePasswords(value);
}

function syncDirectory(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function removeOwnedTemp(path, expectedIdentity = null) {
  if (!existsSync(path)) return;
  const info = lstatSync(path);
  if (
    !info.isFile()
    || info.isSymbolicLink()
    || info.nlink !== 1
    || (info.mode & 0o077) !== 0
    || (expectedIdentity && (info.dev !== expectedIdentity.dev || info.ino !== expectedIdentity.ino))
  ) throw new FixtureError("STATE_TEMP_INVALID");
  const beforeUnlink = lstatSync(path);
  if (beforeUnlink.dev !== info.dev || beforeUnlink.ino !== info.ino) throw new FixtureError("STATE_TEMP_INVALID");
  unlinkSync(path);
  syncDirectory(dirname(path));
}

function writePrivateJson(path, temp, value, expectedSha256 = null) {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`, "utf8");
  let currentIdentity = null;
  if (expectedSha256 === null) {
    if (existsSync(path)) throw new FixtureError("STATE_ALREADY_EXISTS");
  } else {
    const currentBytes = readPrivateFile(path, 64 * 1024, "STATE_INVALID");
    if (sha256(currentBytes) !== expectedSha256) throw new FixtureError("STATE_CHANGED");
    const current = lstatSync(path);
    currentIdentity = { dev: current.dev, ino: current.ino };
  }
  removeOwnedTemp(temp);
  let fd;
  let tempIdentity;
  try {
    fd = openSync(temp, "wx", 0o600);
    const opened = fstatSync(fd);
    tempIdentity = { dev: opened.dev, ino: opened.ino };
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    if (currentIdentity) {
      const current = lstatSync(path);
      if (
        current.dev !== currentIdentity.dev
        || current.ino !== currentIdentity.ino
        || sha256(readPrivateFile(path, 64 * 1024, "STATE_INVALID")) !== expectedSha256
      ) throw new FixtureError("STATE_CHANGED");
    }
    renameSync(temp, path);
    chmodSync(path, 0o600);
    syncDirectory(dirname(path));
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try {
      removeOwnedTemp(temp, tempIdentity ?? null);
    } catch {
      throw new FixtureError("STATE_TEMP_CLEANUP_FAILED");
    }
    throw error instanceof FixtureError ? error : new FixtureError("STATE_WRITE_FAILED");
  }
  return sha256(bytes);
}

function validateUsers(users, complete = false) {
  if (!Array.isArray(users) || users.length > USER_SPECS.length || (complete && users.length !== USER_SPECS.length)) {
    throw new FixtureError("STATE_INVALID");
  }
  const ids = new Set();
  return users.map((user, index) => {
    exactKeys(user, ["email", "id", "role"], "STATE_INVALID");
    const spec = USER_SPECS[index];
    if (user.role !== spec.role || user.email !== spec.email) throw new FixtureError("STATE_INVALID");
    exactUuid(user.id, "STATE_INVALID");
    if (ids.has(user.id)) throw new FixtureError("STATE_INVALID");
    ids.add(user.id);
    return user;
  });
}

export function planAuthReconciliation(journalUsers, observedUsers) {
  const journal = validateUsers(journalUsers);
  if (!Array.isArray(observedUsers)) throw new FixtureError("AUTH_RECONCILIATION_INVALID");
  const observed = validateUsers(observedUsers);
  if (observed.length < journal.length || observed.length - journal.length > 1) {
    throw new FixtureError("AUTH_RECONCILIATION_INVALID");
  }
  for (let index = 0; index < journal.length; index += 1) {
    if (JSON.stringify(journal[index]) !== JSON.stringify(observed[index])) throw new FixtureError("AUTH_RECONCILIATION_INVALID");
  }
  return USER_SPECS.map((spec, index) => ({
    action: index < journal.length ? "verify" : index < observed.length ? "adopt_lost_ack" : "create",
    role: spec.role,
  }));
}

function validateState(value, binding, bindingSha256) {
  const state = exactKeys(value, ["binding_sha256", "execution_nonce", "pre_cases", "revoked_access_token", "schema", "users"], "STATE_INVALID");
  if (state.schema !== STATE_SCHEMA || state.execution_nonce !== binding.execution_nonce || state.binding_sha256 !== bindingSha256) {
    throw new FixtureError("STATE_INVALID");
  }
  validateUsers(state.users);
  if (state.pre_cases !== null) validateCaseSummaries(state.pre_cases, PRE_CASE_SPECS);
  if (state.revoked_access_token !== null && (typeof state.revoked_access_token !== "string" || state.revoked_access_token.split(".").length !== 3)) {
    throw new FixtureError("STATE_INVALID");
  }
  return state;
}

function readState(path, binding, bindingSha256) {
  const bytes = readPrivateFile(path, 64 * 1024, "STATE_INVALID");
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (error instanceof FixtureError) throw error;
    throw new FixtureError("STATE_INVALID");
  }
  return { sha256: sha256(bytes), state: validateState(value, binding, bindingSha256) };
}

export function loadContext(input) {
  const bindingBytes = readPrivateFile(input.binding_path, 64 * 1024, "BINDING_FILE_INVALID");
  let parsed;
  try {
    parsed = JSON.parse(bindingBytes.toString("utf8"));
  } catch {
    throw new FixtureError("BINDING_FILE_INVALID");
  }
  const binding = validateBinding(parsed);
  if (basename(input.binding_path) !== `c5-auth-${binding.execution_nonce}.binding.json`) throw new FixtureError("BINDING_PATH_INVALID");
  const privateDir = dirname(input.binding_path);
  assertPrivateDirectory(privateDir);
  if (dirname(binding.private_paths.state) !== privateDir) throw new FixtureError("BINDING_PATH_INVALID");
  assertBoundFile(binding.target.c7_receipt_path, binding.target.c7_receipt_sha256);
  return { action: input.action, binding, bindingSha256: sha256(bindingBytes) };
}

function publicTarget(binding, bindingSha256) {
  return {
    api_url: API_URL,
    binding_sha256: bindingSha256,
    c7_receipt_sha256: binding.target.c7_receipt_sha256,
    database_system_identifier: binding.target.database_system_identifier,
    db_port: DB_PORT,
    migration_fingerprint_sha256: binding.target.migration_fingerprint_sha256,
    nonce_sha256: sha256(binding.execution_nonce),
    project_id: PROJECT_ID,
    restored_binding_sha256: binding.target.restored_binding_sha256,
    schema_fingerprint_sha256: binding.target.schema_fingerprint_sha256,
  };
}

async function required(call, code) {
  const { data, error } = await call;
  if (error || data === null || data === undefined) throw new FixtureError(code);
  return data;
}

async function listAllUsers(client) {
  const users = [];
  for (let page = 1; page <= 8; page += 1) {
    const data = await required(client.auth.admin.listUsers({ page, perPage: 100 }), "AUTH_LIST_FAILED");
    if (!Array.isArray(data.users)) throw new FixtureError("AUTH_LIST_FAILED");
    users.push(...data.users);
    if (data.users.length < 100) return users;
  }
  throw new FixtureError("AUTH_LIST_FAILED");
}

function normalizeCreatedUser(user, spec) {
  if (
    !user
    || user.email !== spec.email
    || typeof user.email_confirmed_at !== "string"
    || !Number.isFinite(Date.parse(user.email_confirmed_at))
    || !Array.isArray(user.identities)
    || user.identities.length !== 1
    || user.identities[0]?.provider !== "email"
    || user.identities[0]?.user_id !== user.id
    || user.identities[0]?.identity_data?.email !== spec.email
    || user.identities[0]?.identity_data?.email_verified !== true
    || user.user_metadata?.fixture !== "c5-auth-postgrest"
    || user.user_metadata?.restaurant_name !== `C5 signup debris ${spec.role}`
  ) {
    throw new FixtureError("AUTH_IDENTITY_INVALID");
  }
  return { email: spec.email, id: exactUuid(user.id, "AUTH_IDENTITY_INVALID"), role: spec.role };
}

function productionDependencies(binding) {
  const client = (url, key, options) => createClient(url, key, {
    ...options,
    global: { ...(options.global ?? {}), fetch: boundedFetch },
  });
  return {
    createClient: client,
    fetch: boundedFetch,
    loadPasswords: () => readPasswords(binding.private_paths.passwords),
    loadPublishableKey: () => readSecret(binding.private_paths.publishable_key, "PUBLISHABLE_KEY_INVALID"),
    loadServiceRoleKey: () => readSecret(binding.private_paths.service_role_key, "SERVICE_ROLE_KEY_INVALID"),
    loadState: (bindingSha256) => readState(binding.private_paths.state, binding, bindingSha256),
    stateExists: () => existsSync(binding.private_paths.state),
    saveState: (state, expectedSha256) => writePrivateJson(
      binding.private_paths.state,
      binding.private_paths.state_temp,
      state,
      expectedSha256,
    ),
  };
}

async function authCreate(binding, bindingSha256, deps) {
  const passwords = deps.loadPasswords();
  const serviceRoleKey = deps.loadServiceRoleKey();
  const publishableKey = deps.loadPublishableKey();
  let stateRecord;
  if (deps.stateExists()) {
    stateRecord = deps.loadState(bindingSha256);
    if (stateRecord.state.revoked_access_token !== null || stateRecord.state.pre_cases !== null) {
      throw new FixtureError("STATE_PHASE_INVALID");
    }
  } else {
    const state = {
      binding_sha256: bindingSha256,
      execution_nonce: binding.execution_nonce,
      pre_cases: null,
      revoked_access_token: null,
      schema: STATE_SCHEMA,
      users: [],
    };
    stateRecord = { sha256: deps.saveState(state, null), state };
  }
  const admin = deps.createClient(API_URL, serviceRoleKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  });
  const existing = await listAllUsers(admin);
  for (const spec of USER_SPECS) {
    if (existing.filter((user) => user.email === spec.email).length > 1) throw new FixtureError("AUTH_RECONCILIATION_INVALID");
  }
  const journaled = validateUsers(stateRecord.state.users);
  const observed = [];
  let gapSeen = false;
  for (const spec of USER_SPECS) {
    const actual = existing.find((user) => user.email === spec.email);
    if (!actual) {
      gapSeen = true;
      continue;
    }
    if (gapSeen) throw new FixtureError("AUTH_RECONCILIATION_INVALID");
    observed.push(normalizeCreatedUser(actual, spec));
  }
  const plan = planAuthReconciliation(journaled, observed);
  for (let index = 0; index < plan.length; index += 1) {
    const spec = USER_SPECS[index];
    let actual = existing.find((user) => user.email === spec.email);
    if (plan[index].action !== "create") {
      actual = normalizeCreatedUser(actual, spec);
      await signIn(spec, actual, passwords[spec.role], publishableKey, deps);
    } else {
      const data = await required(admin.auth.admin.createUser({
        email: spec.email,
        email_confirm: true,
        password: passwords[spec.role],
        user_metadata: { fixture: "c5-auth-postgrest", restaurant_name: `C5 signup debris ${spec.role}` },
      }), "AUTH_CREATE_FAILED");
      actual = normalizeCreatedUser(data.user, spec);
      existing.push(data.user);
    }
    if (plan[index].action !== "verify") {
      stateRecord.state = { ...stateRecord.state, users: [...stateRecord.state.users, actual] };
      stateRecord.sha256 = deps.saveState(stateRecord.state, stateRecord.sha256);
    }
  }
  validateUsers(stateRecord.state.users, true);
  return {
    schema: RESULT_SCHEMA,
    status: "READY_FOR_SQL_APPLY",
    target: publicTarget(binding, bindingSha256),
    state_sha256: stateRecord.sha256,
    users: stateRecord.state.users,
  };
}

async function signIn(spec, expectedUser, password, publishableKey, deps) {
  const client = deps.createClient(API_URL, publishableKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  });
  const data = await required(client.auth.signInWithPassword({ email: spec.email, password }), "AUTH_SIGN_IN_FAILED");
  if (data.user?.id !== expectedUser.id || data.user?.email !== spec.email || typeof data.session?.access_token !== "string" || data.session.access_token.split(".").length !== 3) {
    throw new FixtureError("AUTH_SIGN_IN_INVALID");
  }
  return data.session.access_token;
}

async function rest(fetchImpl, key, token, path, { method = "GET", body } = {}) {
  const headers = { apikey: key, accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  let response;
  try {
    response = await fetchImpl(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new FixtureError("POSTGREST_REQUEST_FAILED");
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new FixtureError("POSTGREST_RESPONSE_INVALID");
  }
  return { payload, status: response.status };
}

function expectRows(result, expected, code) {
  if (result.status !== 200 || JSON.stringify(result.payload) !== JSON.stringify(expected)) throw new FixtureError(code);
}

function expectDenied(result, status, message, code) {
  if (result.status !== status || result.payload?.code !== "42501" || result.payload?.message !== message) throw new FixtureError(code);
}

const CATALOG_PATH = "/rest/v1/pilot_v1_approved_catalog?select=approval_id,business_id,venue_id,package_id,wine_name&order=approval_id.asc";
const COST_PATH = "/rest/v1/pilot_v1_approved_catalog_cost?select=approval_id,business_id,venue_id,package_id,cost_minor,currency,cost_basis&order=approval_id.asc";
const CATALOG_A = Object.freeze([Object.freeze({
  approval_id: FIXED_IDS.approvalA,
  business_id: FIXED_IDS.business,
  venue_id: FIXED_IDS.venueA,
  package_id: FIXED_IDS.package,
  wine_name: "C5 Auth Wine",
})]);
const CATALOG_B = Object.freeze([Object.freeze({
  approval_id: FIXED_IDS.approvalB,
  business_id: FIXED_IDS.business,
  venue_id: FIXED_IDS.venueB,
  package_id: FIXED_IDS.package,
  wine_name: "C5 Auth Wine",
})]);
const COST_A = Object.freeze([Object.freeze({
  approval_id: FIXED_IDS.approvalA,
  business_id: FIXED_IDS.business,
  venue_id: FIXED_IDS.venueA,
  package_id: FIXED_IDS.package,
  cost_minor: 4250,
  currency: "USD",
  cost_basis: "per_package",
})]);

export const PRE_CASE_SPECS = Object.freeze([
  ["venue_catalog_allow", 200, "allowed_rows", 1],
  ["catalog_cost_structural_omission", 200, "cost_fields_omitted", 1],
  ["cost_deny", 200, "rls_filtered", 0],
  ["cost_reader_catalog_allow", 200, "allowed_rows", 1],
  ["cost_allow", 200, "allowed_rows", 1],
  ["no_grant_deny", 200, "rls_filtered", 0],
  ["sibling_scope_allow", 200, "allowed_rows", 1],
  ["cross_scope_deny", 200, "rls_filtered", 0],
  ["anon_deny", 401, "acl_denied", null],
  ["authenticated_direct_write_deny", 403, "acl_denied", null],
  ["no_grant_rpc_deny", 403, "permission_denied", null],
  ["service_direct_write_deny", 403, "acl_denied", null],
  ["service_rpc_deny", 403, "acl_denied", null],
  ["issued_token_pre_revocation_allow", 200, "allowed_rows", 1],
].map((spec) => Object.freeze(spec)));

export const POST_CASE_SPECS = Object.freeze([
  Object.freeze(["issued_token_catalog_revocation", 200, "revoked_grant_filtered", 0]),
  Object.freeze(["issued_token_cost_revocation", 200, "revoked_grant_filtered", 0]),
]);

export function validateCaseSummaries(value, specs) {
  if (!Array.isArray(value) || value.length !== specs.length) throw new FixtureError("CASE_SUMMARIES_INVALID");
  const names = new Set();
  value.forEach((item, index) => {
    exactKeys(item, ["name", "outcome", "row_count", "status"], "CASE_SUMMARIES_INVALID");
    const [name, status, outcome, rowCount] = specs[index];
    if (item.name !== name || item.status !== status || item.outcome !== outcome || item.row_count !== rowCount || names.has(item.name)) {
      throw new FixtureError("CASE_SUMMARIES_INVALID");
    }
    names.add(item.name);
  });
  return value;
}

function caseSummary(name, status, outcome, rowCount) {
  return { name, outcome, row_count: rowCount, status };
}

export function validateTransportEvidence(value) {
  const evidence = exactKeys(value, [
    "anon_catalog", "authenticated_write", "cost_catalog", "cost_cost", "no_grant_catalog",
    "no_grant_rpc", "reader_catalog", "reader_cost", "revoked_catalog", "service_rpc", "service_write",
    "sibling_catalog", "sibling_cross",
  ], "TRANSPORT_EVIDENCE_INVALID");
  expectRows(evidence.reader_catalog, CATALOG_A, "VENUE_CATALOG_ALLOW_FAILED");
  if (JSON.stringify(evidence.reader_catalog.payload).match(/cost_minor|currency|cost_basis/)) throw new FixtureError("CATALOG_COST_LEAK");
  expectRows(evidence.reader_cost, [], "COST_DENY_FAILED");
  expectRows(evidence.cost_catalog, CATALOG_A, "COST_READER_CATALOG_FAILED");
  expectRows(evidence.cost_cost, COST_A, "COST_ALLOW_FAILED");
  expectRows(evidence.no_grant_catalog, [], "NO_GRANT_DENY_FAILED");
  expectRows(evidence.sibling_catalog, CATALOG_B, "SIBLING_SCOPE_ALLOW_FAILED");
  expectRows(evidence.sibling_cross, [], "CROSS_SCOPE_DENY_FAILED");
  expectRows(evidence.revoked_catalog, CATALOG_A, "REVOCATION_PRECONDITION_FAILED");
  expectDenied(evidence.anon_catalog, 401, "permission denied for view pilot_v1_approved_catalog", "ANON_DENY_FAILED");
  expectDenied(evidence.authenticated_write, 403, "permission denied for table venues", "AUTHENTICATED_WRITE_DENY_FAILED");
  expectDenied(evidence.no_grant_rpc, 403, "STOCK_PERMISSION_DENIED", "NO_GRANT_RPC_DENY_FAILED");
  expectDenied(evidence.service_write, 403, "permission denied for table venues", "SERVICE_WRITE_DENY_FAILED");
  expectDenied(evidence.service_rpc, 403, "permission denied for function pilot_commit_receipt", "SERVICE_RPC_DENY_FAILED");
  return validateCaseSummaries([
    caseSummary("venue_catalog_allow", evidence.reader_catalog.status, "allowed_rows", evidence.reader_catalog.payload.length),
    caseSummary("catalog_cost_structural_omission", evidence.reader_catalog.status, "cost_fields_omitted", evidence.reader_catalog.payload.length),
    caseSummary("cost_deny", evidence.reader_cost.status, "rls_filtered", evidence.reader_cost.payload.length),
    caseSummary("cost_reader_catalog_allow", evidence.cost_catalog.status, "allowed_rows", evidence.cost_catalog.payload.length),
    caseSummary("cost_allow", evidence.cost_cost.status, "allowed_rows", evidence.cost_cost.payload.length),
    caseSummary("no_grant_deny", evidence.no_grant_catalog.status, "rls_filtered", evidence.no_grant_catalog.payload.length),
    caseSummary("sibling_scope_allow", evidence.sibling_catalog.status, "allowed_rows", evidence.sibling_catalog.payload.length),
    caseSummary("cross_scope_deny", evidence.sibling_cross.status, "rls_filtered", evidence.sibling_cross.payload.length),
    caseSummary("anon_deny", evidence.anon_catalog.status, "acl_denied", null),
    caseSummary("authenticated_direct_write_deny", evidence.authenticated_write.status, "acl_denied", null),
    caseSummary("no_grant_rpc_deny", evidence.no_grant_rpc.status, "permission_denied", null),
    caseSummary("service_direct_write_deny", evidence.service_write.status, "acl_denied", null),
    caseSummary("service_rpc_deny", evidence.service_rpc.status, "acl_denied", null),
    caseSummary("issued_token_pre_revocation_allow", evidence.revoked_catalog.status, "allowed_rows", evidence.revoked_catalog.payload.length),
  ], PRE_CASE_SPECS);
}

export function validateRevocationEvidence(value) {
  const evidence = exactKeys(value, ["catalog", "cost"], "REVOCATION_EVIDENCE_INVALID");
  expectRows(evidence.catalog, [], "ISSUED_TOKEN_REVOCATION_FAILED");
  expectRows(evidence.cost, [], "ISSUED_TOKEN_COST_REVOCATION_FAILED");
  return validateCaseSummaries([
    caseSummary("issued_token_catalog_revocation", evidence.catalog.status, "revoked_grant_filtered", evidence.catalog.payload.length),
    caseSummary("issued_token_cost_revocation", evidence.cost.status, "revoked_grant_filtered", evidence.cost.payload.length),
  ], POST_CASE_SPECS);
}

async function preRevocation(binding, bindingSha256, deps) {
  const stateRecord = deps.loadState(bindingSha256);
  const state = stateRecord.state;
  validateUsers(state.users, true);
  if (state.revoked_access_token !== null) {
    if (state.pre_cases === null) throw new FixtureError("STATE_PHASE_INVALID");
    return {
      cases: validateCaseSummaries(state.pre_cases, PRE_CASE_SPECS),
      schema: RESULT_SCHEMA,
      state_sha256: stateRecord.sha256,
      status: "READY_FOR_SQL_REVOCATION",
      target: publicTarget(binding, bindingSha256),
      users: state.users,
    };
  }
  if (state.pre_cases !== null) throw new FixtureError("STATE_PHASE_INVALID");
  const passwords = deps.loadPasswords();
  const publishableKey = deps.loadPublishableKey();
  const tokens = {};
  for (let index = 0; index < USER_SPECS.length; index += 1) {
    const spec = USER_SPECS[index];
    tokens[spec.role] = await signIn(spec, state.users[index], passwords[spec.role], publishableKey, deps);
  }

  const serviceRoleKey = deps.loadServiceRoleKey();
  const forbiddenCommand = {
    p_business_id: FIXED_IDS.business,
    p_venue_id: FIXED_IDS.venueA,
    p_operation_key: "c5900000-0000-4000-8000-000000000001",
    p_command: {
      version: 1,
      kind: "receive",
      approval_id: FIXED_IDS.approvalA,
      package_id: FIXED_IDS.package,
      package_count: "1",
      source_ref: "C5 forbidden RPC",
      cost: null,
    },
  };
  const cases = validateTransportEvidence({
    anon_catalog: await rest(deps.fetch, publishableKey, null, CATALOG_PATH),
    authenticated_write: await rest(deps.fetch, publishableKey, tokens.venue_reader, "/rest/v1/venues", {
      method: "POST",
      body: { id: FIXED_IDS.forbiddenVenue, business_id: FIXED_IDS.business, name: "Forbidden C5 write" },
    }),
    cost_catalog: await rest(deps.fetch, publishableKey, tokens.cost_reader, CATALOG_PATH),
    cost_cost: await rest(deps.fetch, publishableKey, tokens.cost_reader, COST_PATH),
    no_grant_catalog: await rest(deps.fetch, publishableKey, tokens.no_grant, CATALOG_PATH),
    no_grant_rpc: await rest(deps.fetch, publishableKey, tokens.no_grant, "/rest/v1/rpc/pilot_commit_receipt", {
      method: "POST",
      body: forbiddenCommand,
    }),
    reader_catalog: await rest(deps.fetch, publishableKey, tokens.venue_reader, CATALOG_PATH),
    reader_cost: await rest(deps.fetch, publishableKey, tokens.venue_reader, COST_PATH),
    revoked_catalog: await rest(deps.fetch, publishableKey, tokens.revoked_reader, CATALOG_PATH),
    service_write: await rest(deps.fetch, serviceRoleKey, serviceRoleKey, "/rest/v1/venues", {
      method: "POST",
      body: { id: FIXED_IDS.forbiddenVenue, business_id: FIXED_IDS.business, name: "Forbidden C5 service write" },
    }),
    service_rpc: await rest(deps.fetch, serviceRoleKey, serviceRoleKey, "/rest/v1/rpc/pilot_commit_receipt", {
      method: "POST",
      body: forbiddenCommand,
    }),
    sibling_catalog: await rest(deps.fetch, publishableKey, tokens.sibling_reader, CATALOG_PATH),
    sibling_cross: await rest(deps.fetch, publishableKey, tokens.sibling_reader, `${CATALOG_PATH}&venue_id=eq.${FIXED_IDS.venueA}`),
  });

  const nextState = { ...state, pre_cases: cases, revoked_access_token: tokens.revoked_reader };
  const stateSha256 = deps.saveState(nextState, stateRecord.sha256);
  return {
    cases,
    schema: RESULT_SCHEMA,
    state_sha256: stateSha256,
    status: "READY_FOR_SQL_REVOCATION",
    target: publicTarget(binding, bindingSha256),
    users: state.users,
  };
}

async function postRevocation(binding, bindingSha256, deps) {
  const stateRecord = deps.loadState(bindingSha256);
  const state = stateRecord.state;
  validateUsers(state.users, true);
  if (state.revoked_access_token === null || state.pre_cases === null) throw new FixtureError("STATE_PHASE_INVALID");
  const publishableKey = deps.loadPublishableKey();
  const cases = validateRevocationEvidence({
    catalog: await rest(deps.fetch, publishableKey, state.revoked_access_token, CATALOG_PATH),
    cost: await rest(deps.fetch, publishableKey, state.revoked_access_token, COST_PATH),
  });
  return {
    cases,
    schema: RESULT_SCHEMA,
    state_sha256: stateRecord.sha256,
    status: "PASS",
    target: publicTarget(binding, bindingSha256),
    users: state.users,
  };
}

async function runFixtureAction(action, bindingValue, { bindingSha256 } = {}) {
  if (!ACTIONS.has(action)) throw new FixtureError("INPUT_INVALID");
  const binding = validateBinding(bindingValue);
  const digest = bindingSha256 ?? sha256(Buffer.from(JSON.stringify(bindingValue), "utf8"));
  exactHash(digest, "BINDING_FILE_INVALID");
  const deps = productionDependencies(binding);
  if (action === "auth-create") return authCreate(binding, digest, deps);
  if (action === "pre-revocation") return preRevocation(binding, digest, deps);
  return postRevocation(binding, digest, deps);
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_STDIN_BYTES) throw new FixtureError("INPUT_INVALID");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function main() {
  if (process.argv.length !== 2) throw new FixtureError("ARGV_INVALID");
  const context = loadContext(parseInput(await readStdin()));
  const result = await runFixtureAction(context.action, context.binding, { bindingSha256: context.bindingSha256 });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof FixtureError ? error.message : "C5_AUTH_FIXTURE_FAILED"}\n`);
    process.exitCode = 1;
  });
}
