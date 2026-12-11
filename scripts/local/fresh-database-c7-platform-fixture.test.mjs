#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

test("source creates exact Auth, trigger cleanup, memberships, and two object bytes; restore only verifies", async () => {
  const client = new FakeClient();
  const source = await runPlatformFixture(input("source-create"), { client });
  assert.equal(source.api_url, API_URL);
  assert.equal(source.restaurant_id, RESTAURANT_ID);
  assert.deepEqual(source.users.map(({ role }) => role), USER_SPECS.map(({ role }) => role));
  assert.equal(source.deleted_signup_restaurant_ids.length, 3);
  assert.deepEqual(client.tables.restaurants, [{ id: RESTAURANT_ID, name: "C7 Fresh Restore Fixture" }]);
  assert.equal(client.tables.memberships.length, 3);
  assert.deepEqual(source.objects.map(({ bucket }) => bucket), OBJECT_SPECS.map(({ bucket }) => bucket));
  assert.equal(client.objects.size, 2);

  const snapshot = JSON.stringify({ objects: [...client.objects], tables: client.tables, users: client.users });
  const restored = await runPlatformFixture(input("restore-verify", source), { client });
  assert.deepEqual(restored, source);
  assert.equal(JSON.stringify({ objects: [...client.objects], tables: client.tables, users: client.users }), snapshot);

  client.users[0].identities[0].identity_id = "b0000000-0000-4000-8000-000000000099";
  await assert.rejects(
    runPlatformFixture(input("restore-verify", source), { client }),
    /AUTH_RESTORE_MISMATCH/,
  );
});

test("source refuses pre-existing Auth or Storage state", async () => {
  const authClient = new FakeClient();
  authClient.users.push({ email: "unexpected@terroir.test", id: "a0000000-0000-4000-8000-000000000099", identities: [] });
  await assert.rejects(runPlatformFixture(input("source-create"), { client: authClient }), /AUTH_NOT_EMPTY/);

  const objectClient = new FakeClient();
  objectClient.objects.set("invoice-images/unexpected/file.jpg", { bytes: Buffer.from("x"), options: {} });
  await assert.rejects(runPlatformFixture(input("source-create"), { client: objectClient }), /OBJECTS_NOT_EMPTY/);
});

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
