#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  API_URL,
  INPUT_SCHEMA,
  OBJECT_SPECS,
  RESTAURANT_ID,
  USER_SPECS,
  FixtureError,
  parseInput,
  runPlatformFixture,
  sha256,
} from "./fresh-database-c7-platform-fixture.mjs";

const PASSWORDS = {
  actor_a: "C7-private-password-A-2026",
  actor_b: "C7-private-password-B-2026",
  actor_c: "C7-private-password-C-2026",
};

function input(action, sourceReceipt = null) {
  return {
    action,
    passwords: action === "source-create" ? PASSWORDS : null,
    schema: INPUT_SCHEMA,
    service_role_key: "test-service-role-key-that-is-never-printed",
    source_receipt: sourceReceipt,
  };
}

// The frozen specs as they stand on main. The evidence runner pins the same digests.
const FROZEN_OBJECT_SPECS = [
  {
    bucket: "invoice-images",
    bucketPublic: false,
    path: `${RESTAURANT_ID}/c7/invoice.jpg`,
    source: "test-invoices/OIP-2427424005.jpg",
    size: 42511,
    sha256: "37a0e31216610fa23d8ca7fe8af27a43b75444286dbdde959cc9eb065c366308",
  },
  {
    bucket: "wine-images",
    bucketPublic: true,
    path: `${RESTAURANT_ID}/c7/wine.jpg`,
    source: "test-invoices/OIP-3239974709.jpg",
    size: 25113,
    sha256: "830b81b38b5088d05b2da65054755cbe01e129e75176701444fe4addd639084d",
  },
];

function segment(marker, payload) {
  const length = payload.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...payload];
}

// A 1x1 grayscale baseline JPEG built from bytes: one flat block, so the scan is a
// zero DC difference and an end-of-block, each a one-bit Huffman code ("00" padded).
function syntheticJpeg(label) {
  const comment = [...Buffer.from(`terroir synthetic c7 ${label}`, "ascii")];
  return Buffer.from([
    0xff, 0xd8,
    ...segment(0xfe, comment),
    ...segment(0xdb, [0x00, ...new Array(64).fill(1)]),
    ...segment(0xc0, [0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]),
    ...segment(0xc4, [0x00, 0x01, ...new Array(15).fill(0), 0x00]),
    ...segment(0xc4, [0x10, 0x01, ...new Array(15).fill(0), 0x00]),
    ...segment(0xda, [0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
    0x3f,
    0xff, 0xd9,
  ]);
}

async function withSyntheticSpecs(run) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "c7-platform-fixture-")));
  try {
    const specs = [];
    for (const spec of OBJECT_SPECS) {
      const bytes = syntheticJpeg(spec.bucket);
      const source = join(dir, `${spec.bucket}.jpg`);
      await writeFile(source, bytes);
      specs.push(Object.freeze({ ...spec, sha256: sha256(bytes), size: bytes.length, source }));
    }
    return await run(Object.freeze(specs));
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

function projected(row, fields) {
  if (!fields) return { ...row };
  return Object.fromEntries(fields.split(",").map((field) => [field, row[field]]));
}

class QueryBuilder {
  constructor(client, table) {
    this.client = client;
    this.table = table;
    this.action = "select";
    this.fields = null;
    this.filters = [];
    this.rows = [];
  }

  select(fields) {
    this.fields = fields;
    return this;
  }

  insert(rows) {
    this.action = "insert";
    this.rows = rows.map((row) => ({ ...row }));
    return this;
  }

  delete() {
    this.action = "delete";
    return this;
  }

  eq(key, value) {
    this.filters.push([key, value]);
    return this;
  }

  execute() {
    const table = this.client.tables[this.table];
    if (!table) return { data: null, error: new Error("unknown table") };
    const matches = (row) => this.filters.every(([key, value]) => row[key] === value);
    if (this.action === "select") {
      return { data: table.filter(matches).map((row) => projected(row, this.fields)), error: null };
    }
    if (this.action === "insert") {
      const inserted = this.rows.map((row) => ({
        ...(this.table === "memberships" && !row.id
          ? { id: `e0000000-0000-4000-8000-${String(++this.client.membershipSequence).padStart(12, "0")}` }
          : {}),
        ...row,
      }));
      table.push(...inserted);
      return { data: inserted.map((row) => projected(row, this.fields)), error: null };
    }
    const deleted = table.filter(matches);
    this.client.tables[this.table] = table.filter((row) => !matches(row));
    return { data: deleted.map((row) => projected(row, this.fields)), error: null };
  }

  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }
}

class FakeStorageBucket {
  constructor(client, bucket) {
    this.client = client;
    this.bucket = bucket;
  }

  async upload(path, bytes, options) {
    const key = `${this.bucket}/${path}`;
    if (this.client.objects.has(key) || options.upsert !== false) return { data: null, error: new Error("unsafe upload") };
    this.client.objects.set(key, { bytes: Buffer.from(bytes), options });
    return { data: { path }, error: null };
  }

  async list(prefix) {
    const names = new Map();
    for (const key of this.client.objects.keys()) {
      const [bucket, ...segments] = key.split("/");
      if (bucket !== this.bucket) continue;
      const path = segments.join("/");
      const prefixWithSlash = prefix ? `${prefix}/` : "";
      if (!path.startsWith(prefixWithSlash)) continue;
      const remainder = path.slice(prefixWithSlash.length);
      const [name, ...rest] = remainder.split("/");
      if (!name) continue;
      names.set(name, rest.length === 0
        ? { id: `f0000000-0000-4000-8000-${String(names.size + 1).padStart(12, "0")}`, name }
        : { id: null, name });
    }
    return { data: [...names.values()].sort((a, b) => a.name.localeCompare(b.name)), error: null };
  }

  async info(path) {
    const value = this.client.objects.get(`${this.bucket}/${path}`);
    if (!value) return { data: null, error: new Error("missing") };
    return {
      data: {
        bucketId: this.bucket,
        cacheControl: `max-age=${value.options.cacheControl}`,
        contentType: value.options.contentType,
        name: path,
        size: value.bytes.length,
      },
      error: null,
    };
  }

  async download(path) {
    const value = this.client.objects.get(`${this.bucket}/${path}`);
    return value ? { data: new Blob([value.bytes]), error: null } : { data: null, error: new Error("missing") };
  }
}

class FakeClient {
  constructor() {
    this.tables = { memberships: [], restaurants: [] };
    this.users = [];
    this.objects = new Map();
    this.membershipSequence = 100;
    this.userSequence = 0;
    this.auth = {
      admin: {
        createUser: async (attributes) => {
          const index = ++this.userSequence;
          const user = {
            confirmed_at: "2026-09-07T12:00:00.000Z",
            email: attributes.email,
            email_confirmed_at: "2026-09-07T12:00:00.000Z",
            id: `a0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            identities: [{
              id: `email-provider-${index}`,
              identity_data: { email: attributes.email, email_verified: true },
              identity_id: `b0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              provider: "email",
              user_id: `a0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            }],
          };
          this.users.push(user);
          const restaurantId = `d0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
          this.tables.restaurants.push({ id: restaurantId, name: attributes.user_metadata.restaurant_name });
          this.tables.memberships.push({
            id: `e0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            restaurant_id: restaurantId,
            role: "owner",
            user_id: user.id,
          });
          return { data: { user }, error: null };
        },
        listUsers: async () => ({ data: { users: [...this.users] }, error: null }),
      },
    };
    this.storage = {
      from: (bucket) => new FakeStorageBucket(this, bucket),
      listBuckets: async () => ({
        data: [
          { id: "invoice-images", name: "invoice-images", public: false },
          { id: "wine-images", name: "wine-images", public: true },
        ],
        error: null,
      }),
    };
  }

  from(table) {
    return new QueryBuilder(this, table);
  }
}

test("input is fixed to source-create or receipt-bound restore-verify", () => {
  assert.equal(parseInput(Buffer.from(JSON.stringify(input("source-create")))).action, "source-create");
  assert.throws(
    () => parseInput(Buffer.from(JSON.stringify({ ...input("source-create"), api_url: "http://127.0.0.1:58321" }))),
    (error) => error instanceof FixtureError && error.message === "INPUT_FIELDS_INVALID",
  );
  assert.throws(
    () => parseInput(Buffer.from(JSON.stringify({ ...input("source-create"), passwords: { ...PASSWORDS, actor_a: "short" } }))),
    (error) => error instanceof FixtureError && error.message === "INPUT_PASSWORD_INVALID",
  );
});

test("default object specs stay the frozen OBJECT_SPECS with main's digests", async () => {
  assert.ok(Object.isFrozen(OBJECT_SPECS) && OBJECT_SPECS.every((spec) => Object.isFrozen(spec)));
  assert.deepEqual(
    OBJECT_SPECS.map((spec) => ({ ...spec })),
    FROZEN_OBJECT_SPECS.map((spec) => ({ ...spec, source: fileURLToPath(new URL(`../../${spec.source}`, import.meta.url)) })),
  );
  const runner = await readFile(new URL("./fresh-database-c7-run.py", import.meta.url), "utf8");
  for (const spec of FROZEN_OBJECT_SPECS) {
    assert.ok(runner.includes(`"sha256": "${spec.sha256}"`) && runner.includes(`"size": ${spec.size},`));
  }

  const frozenReceipt = {
    api_url: API_URL,
    deleted_signup_restaurant_ids: [1, 2, 3].map((n) => `d0000000-0000-4000-8000-00000000000${n}`),
    objects: OBJECT_SPECS.map((spec) => ({
      bucket: spec.bucket, cache_control: "max-age=3600", content_type: "image/jpeg", path: spec.path, sha256: spec.sha256, size: spec.size,
    })),
    restaurant_id: RESTAURANT_ID,
    schema: "terroir-c7-platform-fixture-result-v1",
    users: USER_SPECS.map((spec, index) => ({
      email: spec.email,
      id: `a0000000-0000-4000-8000-00000000000${index + 1}`,
      identity_id: `b0000000-0000-4000-8000-00000000000${index + 1}`,
      membership_role: spec.membershipRole,
      provider: "email",
      role: spec.role,
    })),
  };
  assert.equal(parseInput(Buffer.from(JSON.stringify(input("restore-verify", frozenReceipt)))).action, "restore-verify");
  await withSyntheticSpecs(async (objectSpecs) => {
    assert.throws(
      () => parseInput(Buffer.from(JSON.stringify(input("restore-verify", frozenReceipt))), objectSpecs),
      (error) => error instanceof FixtureError && error.message === "SOURCE_RECEIPT_INVALID",
    );
    const source = await runPlatformFixture(input("source-create"), { client: new FakeClient(), objectSpecs });
    await assert.rejects(
      runPlatformFixture(input("restore-verify", source), { client: new FakeClient() }),
      /SOURCE_RECEIPT_INVALID/,
    );
  });
});

test("source creates exact Auth, trigger cleanup, memberships, and two object bytes; restore only verifies", () => withSyntheticSpecs(async (objectSpecs) => {
  const client = new FakeClient();
  const source = await runPlatformFixture(input("source-create"), { client, objectSpecs });
  assert.equal(source.api_url, API_URL);
  assert.equal(source.restaurant_id, RESTAURANT_ID);
  assert.deepEqual(source.users.map(({ role }) => role), USER_SPECS.map(({ role }) => role));
  assert.equal(source.deleted_signup_restaurant_ids.length, 3);
  assert.deepEqual(client.tables.restaurants, [{ id: RESTAURANT_ID, name: "C7 Fresh Restore Fixture" }]);
  assert.equal(client.tables.memberships.length, 3);
  assert.deepEqual(source.objects.map(({ bucket }) => bucket), OBJECT_SPECS.map(({ bucket }) => bucket));
  assert.equal(client.objects.size, 2);
  for (const spec of objectSpecs) {
    const stored = client.objects.get(`${spec.bucket}/${spec.path}`);
    assert.equal(stored.bytes.length, spec.size);
    assert.equal(sha256(stored.bytes), spec.sha256);
    assert.deepEqual(stored.bytes, await readFile(spec.source));
  }
  assert.deepEqual(source.objects.map(({ sha256: digest, size }) => ({ digest, size })), objectSpecs.map(({ sha256: digest, size }) => ({ digest, size })));

  const snapshot = JSON.stringify({ objects: [...client.objects], tables: client.tables, users: client.users });
  const restored = await runPlatformFixture(input("restore-verify", source), { client, objectSpecs });
  assert.deepEqual(restored, source);
  assert.equal(JSON.stringify({ objects: [...client.objects], tables: client.tables, users: client.users }), snapshot);

  client.users[0].identities[0].identity_id = "b0000000-0000-4000-8000-000000000099";
  await assert.rejects(
    runPlatformFixture(input("restore-verify", source), { client, objectSpecs }),
    /AUTH_RESTORE_MISMATCH/,
  );
}));

test("source refuses pre-existing Auth or Storage state", () => withSyntheticSpecs(async (objectSpecs) => {
  const authClient = new FakeClient();
  authClient.users.push({ email: "unexpected@terroir.test", id: "a0000000-0000-4000-8000-000000000099", identities: [] });
  await assert.rejects(runPlatformFixture(input("source-create"), { client: authClient, objectSpecs }), /AUTH_NOT_EMPTY/);

  const objectClient = new FakeClient();
  objectClient.objects.set("invoice-images/unexpected/file.jpg", { bytes: Buffer.from("x"), options: {} });
  await assert.rejects(runPlatformFixture(input("source-create"), { client: objectClient, objectSpecs }), /OBJECTS_NOT_EMPTY/);
}));

test("SQL fixture has fixed source/restore modes, transactions, replays, denials, and projections", async () => {
  const sql = await readFile(new URL("../../supabase/fresh/fixtures/c7-recreation-restore.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/^BEGIN;$/gm) ?? []).length, (sql.match(/^COMMIT;$/gm) ?? []).length);
  assert.equal((sql.match(/STOCK_PERMISSION_DENIED/g) ?? []).length, 3);
  assert.equal((sql.match(/C7_DENIAL_MUTATED_LEDGER/g) ?? []).length, 3);
  assert.match(sql, /\\if :c7_apply/);
  assert.match(sql, /\\if :c7_verify/);
  assert.match(sql, /C7_SUCCESS_REPLAY_MUTATED/);
  assert.match(sql, /C7_CROSS_TENANT_DENIAL_MISSING/);
  assert.match(sql, /C7_CORRECTION_DENIAL_MISSING/);
  assert.match(sql, /C7_UNGRANTED_DENIAL_MISSING/);
  assert.match(sql, /C7_TENANT_A_RLS_INVALID/);
  assert.match(sql, /C7_TENANT_B_RLS_INVALID/);
  assert.match(sql, /C7_UNGRANTED_RLS_INVALID/);
  assert.match(sql, /C7_LEDGER_NOT_CONSERVED/);
  assert.doesNotMatch(sql, /\\ir|\\include|https?:\/\/|service_role|\.env/);
});
