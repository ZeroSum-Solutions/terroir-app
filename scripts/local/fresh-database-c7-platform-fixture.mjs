#!/usr/bin/env node

import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";

export const INPUT_SCHEMA = "terroir-c7-platform-fixture-input-v1";
export const RESULT_SCHEMA = "terroir-c7-platform-fixture-result-v1";
export const API_URL = "http://127.0.0.1:58421";
export const RESTAURANT_ID = "c7000000-0000-4000-8000-000000000001";
export const CACHE_CONTROL = "3600";
export const CACHE_CONTROL_HEADER = "max-age=3600";
export const MAX_STDIN_BYTES = 32 * 1024;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../..");

export const USER_SPECS = Object.freeze([
  Object.freeze({ role: "actor_a", membershipRole: "owner", email: "c7-actor-a@terroir.test" }),
  Object.freeze({ role: "actor_b", membershipRole: "manager", email: "c7-actor-b@terroir.test" }),
  Object.freeze({ role: "actor_c", membershipRole: "staff", email: "c7-actor-c@terroir.test" }),
]);

export const OBJECT_SPECS = Object.freeze([
  Object.freeze({
    bucket: "invoice-images",
    bucketPublic: false,
    path: `${RESTAURANT_ID}/c7/invoice.jpg`,
    source: resolve(REPO_ROOT, "test-invoices/OIP-2427424005.jpg"),
    size: 42511,
    sha256: "37a0e31216610fa23d8ca7fe8af27a43b75444286dbdde959cc9eb065c366308",
  }),
  Object.freeze({
    bucket: "wine-images",
    bucketPublic: true,
    path: `${RESTAURANT_ID}/c7/wine.jpg`,
    source: resolve(REPO_ROOT, "test-invoices/OIP-3239974709.jpg"),
    size: 25113,
    sha256: "830b81b38b5088d05b2da65054755cbe01e129e75176701444fe4addd639084d",
  }),
]);

export class FixtureError extends Error {}

function exactKeys(value, keys, code) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new FixtureError(code);
  }
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new FixtureError(code);
  }
  return value;
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function exactUuid(value, code) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw new FixtureError(code);
  }
  return value;
}

function validatePassword(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new FixtureError("INPUT_PASSWORD_INVALID");
  }
  return value;
}

function validateSourceReceipt(value, specs = OBJECT_SPECS) {
  const receipt = exactKeys(value, ["api_url", "deleted_signup_restaurant_ids", "objects", "restaurant_id", "schema", "users"], "SOURCE_RECEIPT_INVALID");
  if (receipt.schema !== RESULT_SCHEMA || receipt.api_url !== API_URL || receipt.restaurant_id !== RESTAURANT_ID) {
    throw new FixtureError("SOURCE_RECEIPT_INVALID");
  }
  if (!Array.isArray(receipt.users) || receipt.users.length !== USER_SPECS.length) {
    throw new FixtureError("SOURCE_RECEIPT_INVALID");
  }
  receipt.users.forEach((user, index) => {
    exactKeys(user, ["email", "id", "identity_id", "membership_role", "provider", "role"], "SOURCE_RECEIPT_INVALID");
    const expected = USER_SPECS[index];
    if (user.role !== expected.role || user.email !== expected.email || user.membership_role !== expected.membershipRole || user.provider !== "email") {
      throw new FixtureError("SOURCE_RECEIPT_INVALID");
    }
    exactUuid(user.id, "SOURCE_RECEIPT_INVALID");
    exactUuid(user.identity_id, "SOURCE_RECEIPT_INVALID");
  });
  if (!Array.isArray(receipt.deleted_signup_restaurant_ids) || receipt.deleted_signup_restaurant_ids.length !== USER_SPECS.length) {
    throw new FixtureError("SOURCE_RECEIPT_INVALID");
  }
  receipt.deleted_signup_restaurant_ids.forEach((id) => exactUuid(id, "SOURCE_RECEIPT_INVALID"));
  if (new Set(receipt.deleted_signup_restaurant_ids).size !== USER_SPECS.length) throw new FixtureError("SOURCE_RECEIPT_INVALID");
  validateObjectManifest(receipt.objects, "SOURCE_RECEIPT_INVALID", specs);
  return receipt;
}

export function parseInput(raw, objectSpecs = OBJECT_SPECS) {
  if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > MAX_STDIN_BYTES) {
    throw new FixtureError("INPUT_INVALID");
  }
  let value;
  try {
    value = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new FixtureError("INPUT_INVALID");
  }
  exactKeys(value, ["action", "passwords", "schema", "service_role_key", "source_receipt"], "INPUT_FIELDS_INVALID");
  if (value.schema !== INPUT_SCHEMA || !["source-create", "restore-verify"].includes(value.action)) {
    throw new FixtureError("INPUT_INVALID");
  }
  if (typeof value.service_role_key !== "string" || value.service_role_key.length < 32 || /\s/.test(value.service_role_key)) {
    throw new FixtureError("INPUT_SERVICE_KEY_INVALID");
  }
  if (value.action === "source-create") {
    const passwords = exactKeys(value.passwords, USER_SPECS.map(({ role }) => role), "INPUT_PASSWORDS_INVALID");
    for (const spec of USER_SPECS) validatePassword(passwords[spec.role]);
    if (new Set(Object.values(passwords)).size !== USER_SPECS.length || value.source_receipt !== null) {
      throw new FixtureError("INPUT_PASSWORDS_INVALID");
    }
  } else {
    if (value.passwords !== null) throw new FixtureError("INPUT_PASSWORDS_INVALID");
    validateSourceReceipt(value.source_receipt, objectSpecs);
  }
  return value;
}

async function required(call, code) {
  const { data, error } = await call;
  if (error || data === null || data === undefined) throw new FixtureError(code);
  return data;
}

async function listAllUsers(client) {
  const users = [];
  for (let page = 1; page <= 4; page += 1) {
    const data = await required(client.auth.admin.listUsers({ page, perPage: 100 }), "AUTH_LIST_FAILED");
    if (!Array.isArray(data.users)) throw new FixtureError("AUTH_LIST_INVALID");
    users.push(...data.users);
    if (data.users.length < 100) return users;
  }
  throw new FixtureError("AUTH_LIST_INVALID");
}

function normalizedIdentity(user, spec) {
  if (
    !user
    || user.email !== spec.email
    || typeof user.email_confirmed_at !== "string"
    || !Number.isFinite(Date.parse(user.email_confirmed_at))
    || typeof user.confirmed_at !== "string"
    || !Number.isFinite(Date.parse(user.confirmed_at))
    || !Array.isArray(user.identities)
    || user.identities.length !== 1
  ) {
    throw new FixtureError("AUTH_IDENTITY_INVALID");
  }
  const identity = user.identities[0];
  if (
    identity?.provider !== "email"
    || typeof identity.id !== "string"
    || identity.id.length === 0
    || identity.user_id !== user.id
    || identity.identity_data?.email !== spec.email
    || identity.identity_data?.email_verified !== true
  ) throw new FixtureError("AUTH_IDENTITY_INVALID");
  return {
    email: spec.email,
    id: exactUuid(user.id, "AUTH_IDENTITY_INVALID"),
    identity_id: exactUuid(identity.identity_id, "AUTH_IDENTITY_INVALID"),
    membership_role: spec.membershipRole,
    provider: "email",
    role: spec.role,
  };
}

async function removeSignupDebris(client, user) {
  const memberships = await required(
    client.from("memberships").select("id,user_id,restaurant_id,role").eq("user_id", user.id),
    "SIGNUP_DEBRIS_LOOKUP_FAILED",
  );
  if (!Array.isArray(memberships) || memberships.length !== 1 || memberships[0].role !== "owner") {
    throw new FixtureError("SIGNUP_DEBRIS_INVALID");
  }
  const membership = memberships[0];
  exactUuid(membership.id, "SIGNUP_DEBRIS_INVALID");
  exactUuid(membership.restaurant_id, "SIGNUP_DEBRIS_INVALID");
  const restaurants = await required(
    client.from("restaurants").select("id,name").eq("id", membership.restaurant_id),
    "SIGNUP_DEBRIS_LOOKUP_FAILED",
  );
  if (!Array.isArray(restaurants) || restaurants.length !== 1 || restaurants[0].name !== `C7 signup debris ${user.role}`) {
    throw new FixtureError("SIGNUP_DEBRIS_INVALID");
  }
  const deletedMemberships = await required(
    client.from("memberships").delete().eq("id", membership.id).eq("user_id", user.id).eq("restaurant_id", membership.restaurant_id).select("id"),
    "SIGNUP_DEBRIS_DELETE_FAILED",
  );
  const deletedRestaurants = await required(
    client.from("restaurants").delete().eq("id", membership.restaurant_id).select("id"),
    "SIGNUP_DEBRIS_DELETE_FAILED",
  );
  if (deletedMemberships.length !== 1 || deletedMemberships[0].id !== membership.id || deletedRestaurants.length !== 1 || deletedRestaurants[0].id !== membership.restaurant_id) {
    throw new FixtureError("SIGNUP_DEBRIS_DELETE_FAILED");
  }
  return membership.restaurant_id;
}

async function createUsers(client, passwords) {
  const users = [];
  const debris = [];
  for (const spec of USER_SPECS) {
    const created = await required(client.auth.admin.createUser({
      email: spec.email,
      password: passwords[spec.role],
      email_confirm: true,
      user_metadata: { fixture: "c7-recreation-restore", restaurant_name: `C7 signup debris ${spec.role}` },
    }), "AUTH_CREATE_FAILED");
    const normalized = normalizedIdentity(created.user, spec);
    debris.push(await removeSignupDebris(client, normalized));
    users.push(normalized);
  }
  if (new Set(debris).size !== USER_SPECS.length) throw new FixtureError("SIGNUP_DEBRIS_INVALID");
  return { debris, users };
}

async function createRestaurant(client, users) {
  const restaurants = await required(
    client.from("restaurants").insert([{ id: RESTAURANT_ID, name: "C7 Fresh Restore Fixture" }]).select("id"),
    "RESTAURANT_CREATE_FAILED",
  );
  if (restaurants.length !== 1 || restaurants[0].id !== RESTAURANT_ID) throw new FixtureError("RESTAURANT_CREATE_FAILED");
  const rows = users.map((user) => ({ restaurant_id: RESTAURANT_ID, role: user.membership_role, user_id: user.id }));
  const memberships = await required(
    client.from("memberships").insert(rows).select("restaurant_id,role,user_id"),
    "MEMBERSHIP_CREATE_FAILED",
  );
  const actual = [...memberships].sort((a, b) => a.user_id.localeCompare(b.user_id));
  const expected = [...rows].sort((a, b) => a.user_id.localeCompare(b.user_id));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new FixtureError("MEMBERSHIP_CREATE_FAILED");
}

async function verifyDebrisAbsent(client, debrisIds, users) {
  for (let index = 0; index < debrisIds.length; index += 1) {
    const restaurants = await required(
      client.from("restaurants").select("id").eq("id", debrisIds[index]),
      "SIGNUP_DEBRIS_VERIFY_FAILED",
    );
    const memberships = await required(
      client.from("memberships").select("id").eq("user_id", users[index].id).eq("restaurant_id", debrisIds[index]),
      "SIGNUP_DEBRIS_VERIFY_FAILED",
    );
    if (restaurants.length !== 0 || memberships.length !== 0) throw new FixtureError("SIGNUP_DEBRIS_REMAINS");
  }
}

async function verifyUsersAndMemberships(client, expectedUsers) {
  const users = await listAllUsers(client);
  if (users.length !== USER_SPECS.length) throw new FixtureError("AUTH_COUNT_INVALID");
  const normalized = USER_SPECS.map((spec) => {
    const expected = expectedUsers?.find((item) => item.role === spec.role);
    const user = users.find((item) => item.email === spec.email);
    const value = normalizedIdentity(user, spec);
    if (expected && JSON.stringify(value) !== JSON.stringify(expected)) throw new FixtureError("AUTH_RESTORE_MISMATCH");
    return value;
  });
  const restaurants = await required(client.from("restaurants").select("id,name").eq("id", RESTAURANT_ID), "RESTAURANT_VERIFY_FAILED");
  if (restaurants.length !== 1 || restaurants[0].name !== "C7 Fresh Restore Fixture") throw new FixtureError("RESTAURANT_VERIFY_FAILED");
  const memberships = await required(
    client.from("memberships").select("restaurant_id,role,user_id").eq("restaurant_id", RESTAURANT_ID),
    "MEMBERSHIP_VERIFY_FAILED",
  );
  const expectedMemberships = normalized.map((user) => ({ restaurant_id: RESTAURANT_ID, role: user.membership_role, user_id: user.id }));
  memberships.sort((a, b) => a.user_id.localeCompare(b.user_id));
  expectedMemberships.sort((a, b) => a.user_id.localeCompare(b.user_id));
  if (JSON.stringify(memberships) !== JSON.stringify(expectedMemberships)) throw new FixtureError("MEMBERSHIP_VERIFY_FAILED");
  return normalized;
}

async function exactFixtureBytes(spec) {
  const info = await lstat(spec.source);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== spec.size || await realpath(spec.source) !== spec.source) {
    throw new FixtureError("OBJECT_SOURCE_INVALID");
  }
  const bytes = await readFile(spec.source);
  if (sha256(bytes) !== spec.sha256 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) {
    throw new FixtureError("OBJECT_SOURCE_INVALID");
  }
  return bytes;
}

async function verifyBuckets(client, specs) {
  const buckets = await required(client.storage.listBuckets(), "BUCKET_LIST_FAILED");
  const actual = [...buckets].sort((a, b) => a.name.localeCompare(b.name));
  const expected = [...specs].sort((a, b) => a.bucket.localeCompare(b.bucket));
  if (actual.length !== expected.length || actual.some((bucket, index) => bucket.id !== expected[index].bucket || bucket.name !== expected[index].bucket || bucket.public !== expected[index].bucketPublic)) {
    throw new FixtureError("BUCKET_SET_INVALID");
  }
}

async function listObjects(client, bucket, prefix = "", depth = 0) {
  if (depth > 8) throw new FixtureError("OBJECT_LIST_FAILED");
  const rows = await required(
    client.storage.from(bucket).list(prefix, { limit: 100, offset: 0, sortBy: { column: "name", order: "asc" } }),
    "OBJECT_LIST_FAILED",
  );
  if (!Array.isArray(rows) || rows.length >= 100) throw new FixtureError("OBJECT_LIST_FAILED");
  const objects = [];
  for (const row of rows) {
    if (!row || typeof row.name !== "string" || row.name.length === 0 || row.name.includes("/")) throw new FixtureError("OBJECT_LIST_FAILED");
    const path = prefix ? `${prefix}/${row.name}` : row.name;
    if (row.id === null) objects.push(...await listObjects(client, bucket, path, depth + 1));
    else objects.push(path);
  }
  return objects.sort();
}

async function verifyObject(client, spec) {
  const storage = client.storage.from(spec.bucket);
  const info = await required(storage.info(spec.path), "OBJECT_INFO_FAILED");
  if (info.bucketId !== spec.bucket || info.name !== spec.path || info.size !== spec.size || info.contentType !== "image/jpeg" || info.cacheControl !== CACHE_CONTROL_HEADER) {
    throw new FixtureError("OBJECT_METADATA_INVALID");
  }
  const blob = await required(storage.download(spec.path), "OBJECT_DOWNLOAD_FAILED");
  const bytes = Buffer.from(await blob.arrayBuffer());
  if (bytes.length !== spec.size || sha256(bytes) !== spec.sha256) throw new FixtureError("OBJECT_BYTES_INVALID");
  return {
    bucket: spec.bucket,
    cache_control: CACHE_CONTROL_HEADER,
    content_type: "image/jpeg",
    path: spec.path,
    sha256: spec.sha256,
    size: spec.size,
  };
}

function validateObjectManifest(value, code = "OBJECT_MANIFEST_INVALID", specs = OBJECT_SPECS) {
  if (!Array.isArray(value) || value.length !== specs.length) throw new FixtureError(code);
  value.forEach((item, index) => {
    exactKeys(item, ["bucket", "cache_control", "content_type", "path", "sha256", "size"], code);
    const spec = specs[index];
    if (item.bucket !== spec.bucket || item.cache_control !== CACHE_CONTROL_HEADER || item.content_type !== "image/jpeg" || item.path !== spec.path || item.sha256 !== spec.sha256 || item.size !== spec.size) {
      throw new FixtureError(code);
    }
  });
  return value;
}

async function createObjects(client, specs) {
  for (const spec of specs) {
    if ((await listObjects(client, spec.bucket)).length !== 0) throw new FixtureError("OBJECTS_NOT_EMPTY");
  }
  for (const spec of specs) {
    const bytes = await exactFixtureBytes(spec);
    await required(
      client.storage.from(spec.bucket).upload(spec.path, bytes, { cacheControl: CACHE_CONTROL, contentType: "image/jpeg", upsert: false }),
      "OBJECT_UPLOAD_FAILED",
    );
  }
}

async function verifyObjects(client, specs, expected) {
  const manifest = [];
  for (const spec of specs) {
    const paths = await listObjects(client, spec.bucket);
    if (paths.length !== 1 || paths[0] !== spec.path) {
      throw new FixtureError("OBJECT_COUNT_INVALID");
    }
    manifest.push(await verifyObject(client, spec));
  }
  if (expected && JSON.stringify(manifest) !== JSON.stringify(expected)) throw new FixtureError("OBJECT_RESTORE_MISMATCH");
  return manifest;
}

// objectSpecs exists for the offline unit test only; every real run uses the frozen OBJECT_SPECS.
export async function runPlatformFixture(input, { client, objectSpecs = OBJECT_SPECS } = {}) {
  const parsed = parseInput(Buffer.isBuffer(input) ? input : Buffer.from(JSON.stringify(input)), objectSpecs);
  const supabase = client ?? createClient(API_URL, parsed.service_role_key, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  });
  await verifyBuckets(supabase, objectSpecs);

  if (parsed.action === "source-create") {
    if ((await listAllUsers(supabase)).length !== 0) throw new FixtureError("AUTH_NOT_EMPTY");
    for (const spec of objectSpecs) {
      if ((await listObjects(supabase, spec.bucket)).length !== 0) throw new FixtureError("OBJECTS_NOT_EMPTY");
    }
    const created = await createUsers(supabase, parsed.passwords);
    await createRestaurant(supabase, created.users);
    const users = await verifyUsersAndMemberships(supabase, created.users);
    await verifyDebrisAbsent(supabase, created.debris, users);
    await createObjects(supabase, objectSpecs);
    const objects = await verifyObjects(supabase, objectSpecs);
    return {
      api_url: API_URL,
      deleted_signup_restaurant_ids: created.debris,
      objects,
      restaurant_id: RESTAURANT_ID,
      schema: RESULT_SCHEMA,
      users,
    };
  }

  const source = validateSourceReceipt(parsed.source_receipt, objectSpecs);
  const users = await verifyUsersAndMemberships(supabase, source.users);
  await verifyDebrisAbsent(supabase, source.deleted_signup_restaurant_ids, users);
  const objects = await verifyObjects(supabase, objectSpecs, source.objects);
  return {
    api_url: API_URL,
    deleted_signup_restaurant_ids: source.deleted_signup_restaurant_ids,
    objects,
    restaurant_id: RESTAURANT_ID,
    schema: RESULT_SCHEMA,
    users,
  };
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
  const result = await runPlatformFixture(await readStdin());
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof FixtureError ? error.message : "PLATFORM_FIXTURE_FAILED"}\n`);
    process.exitCode = 1;
  });
}
