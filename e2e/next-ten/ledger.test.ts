import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { parseCsv, availability, exceptionCounts, reviewedImportMatches } from "./ledger";
import { factsSchema, scenario, MATRIX, bindSchema, driverVersion, driverReply, previewSchema, readbackSchema, sameBrowserContinuity } from "./contract";
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const facts = () => factsSchema.parse({ counts: {}, stockDigest: "a".repeat(64), auditDigest: "b".repeat(64), originalsDigest: "c".repeat(64), bottles: [], balances: [], operations: [], events: [], observations: [], links: [], receipts: [], money: [], places: [], mappings: [], importRows: [], batches: [], sessions: [] });
describe("actual browser evidence projections", () => {
  it("keeps quoted commas/newlines and escaped quotes in a real CSV export", () => {
    const rows = parseCsv('id,name,note\r\n1,"Cellar, west","line 1\nline ""2"""\r\n');
    expect(rows).toEqual([{ id: "1", name: "Cellar, west", note: 'line 1\nline "2"' }]);
  });
  it("refuses malformed/truncated CSV and duplicate headers", () => {
    for (const source of ['a,b\n1\n', 'a,a\n1,2\n', 'a,b\n1,"unfinished']) expect(() => parseCsv(source)).toThrow();
  });
  it("counts prepared sealed IDs exactly once and keeps observed zero separate from unknown", () => {
    const f = facts(); f.balances.push({ lotId: id(1), packageId: id(2), locationId: id(3), accountId: id(4), quantity: 2, version: 7 });
    const b = { id: id(5), lotId: id(1), packageId: id(2), wineId: id(6), locationId: id(3), status: "sealed" as const, retired: false, ml: 750, version: 1, capacityMl: 750 };
    f.bottles.push(b, { ...b, id: id(7), status: "open", ml: 300 });
    f.balances.push({ ...f.balances[0], locationId: id(8), quantity: 0 });
    const rows = availability(f); expect(rows.get(`${id(2)}:${id(3)}`)).toEqual({ sealed: 2, prepared: 1, open: 1, ml: 300 });
    expect(rows.get(`${id(2)}:${id(8)}`)?.sealed).toBe(0);
  });
  it("preserves opaque family revisions and separates a reversed link from an unmatched pour", () => {
    const f = facts(); const o = { id: id(1), sourceEventId: "opaque", sourceSystem: "synthetic_csv_v1", revision: "not-ordered", status: "sale", packageId: id(2), ml: 100 };
    f.observations.push(o, { ...o, id: id(3), sourceSystem: "synthetic_csv_v2", revision: "older?" });
    const event = { id: id(4), operationKey: id(5), bottleId: id(6), lotId: id(7), locationId: id(8), kind: "pour", reversesId: null, before: {}, after: {} };
    f.events.push(event, { ...event, id: id(9), kind: "undo", reversesId: id(4) }, { ...event, id: id(10) });
    f.links.push({ id: id(11), observationId: id(1), eventId: id(4) });
    expect(exceptionCounts(f)).toEqual({ all: 3, ambiguous_revisions: 2, commercial_status: 0, reversed_links: 1, unlinked_sales: 0, unmatched_pours: 1, undone_pours: 0 });
  });
  it("requires all four exact matrix identities and rejects scenario commands", () => {
    expect(MATRIX).toEqual(["320-daylight", "320-nocturne", "390-daylight", "390-nocturne"]);
    expect(() => scenario("C1", { command: "echo PASS" })).toThrow();
    expect(() => scenario("C10", { sameLotId: id(1), minimumEligible: 100 })).toThrow();
    expect(bindSchema.safeParse({ project: "foreign", user: { password: "synthetic-secret" } }).success).toBe(false);
  });
  it("requires exact reviewed ml and source-bound observation, not self-consistent wrong quantities", () => {
    const expected = { disposition: "accepted", packageId: id(2), quantityMl: "175" };
    const source = { source_event_id: "actual-event", source_revision: "opaque-a", financial_status: "refund" };
    const row = { id: id(1), batchId: id(9), ordinal: 1, disposition: "accepted" as const, packageId: id(2), ml: 175, observationId: id(3), mappingVersionId: null };
    const observation = { id: id(3), sourceEventId: "actual-event", sourceSystem: "synthetic_csv_v1", revision: "opaque-a", status: "refund", packageId: id(2), ml: 175 };
    expect(reviewedImportMatches(expected, source, row, [observation])).toBe(true);
    expect(reviewedImportMatches(expected, source, { ...row, ml: 150 }, [{ ...observation, ml: 150 }])).toBe(false);
    for (const patch of [{ ml: 150 }, { sourceEventId: "other" }, { revision: "other" }, { status: "sale" }, { packageId: id(4) }]) expect(reviewedImportMatches(expected, source, row, [{ ...observation, ...patch }])).toBe(false);
    expect(reviewedImportMatches(expected, source, row, [observation, observation])).toBe(false);
    expect(reviewedImportMatches({ ...expected, disposition: "excluded", packageId: null }, source, { ...row, disposition: "excluded", packageId: null, ml: null, observationId: null }, [])).toBe(true);
    expect(reviewedImportMatches({ ...expected, disposition: "excluded", packageId: null }, source, { ...row, disposition: "excluded", packageId: null }, [])).toBe(false);
  });

});

describe("explicit browser SOURCE version", () => {
  const root = resolve(__dirname, "../..") + "/e2e/next-ten/"; // changed: the checkout root is derived, not a fixed machine path
  it("keeps v1 explicit and requires the fixed v2 config plus typed metadata", () => {
    expect(driverVersion(root + "playwright.config.ts", {})).toBe(1);
    expect(driverVersion(root + "playwright.v2.config.ts", { nextTenDriverVersion: 2 })).toBe(2);
    for (const [config, metadata] of [[undefined, {}], ["/tmp/foreign.ts", { nextTenDriverVersion: 2 }],
      [root + "playwright.config.ts", { nextTenDriverVersion: 2 }], [root + "playwright.v2.config.ts", {}],
      [root + "playwright.v2.config.ts", { nextTenDriverVersion: "2" }],
      [root + "playwright.v2.config.ts", { nextTenDriverVersion: true }]] as const)
      expect(() => driverVersion(config, metadata)).toThrow();
  });
});

describe("strict browser v2 envelopes preserve v1 payloads", () => {
  const root = resolve(__dirname, "../..") + "/.tmp/"; // changed: the checkout root is derived, not a fixed machine path
  const ref = (nonce: string) => ({ path: root + "next-ten-20261014/admission-" + nonce.repeat(32) + "/admission.json", sha256: nonce.repeat(64) });
  const preview = { version: 1 as const, project: "terroir-next-ten-20261014" as const, app: "http://127.0.0.1:3130" as const,
    criterion: "C1" as const, matrix: "320-daylight" as const, caseId: id(1), challenge: id(2), runId: id(3),
    sourceSha256: "a".repeat(64), ownershipSha256: "b".repeat(64), querySha256: "c".repeat(64), previewSha256: "d".repeat(64), observedAt: "2026-10-15T00:00:00.000Z" };
  const envelope = (payload: Record<string, unknown>) => {
    const action = Object.hasOwn(payload, "before") ? "bind" : Object.hasOwn(payload, "after") ? "readback" : "attest";
    const binding = Object.fromEntries(Object.keys(preview).map(key => [key, payload[key]]));
    const entryProjection = action === "attest" ? { action, binding } : { action, binding, counts: (payload[action === "bind" ? "before" : "after"] as ReturnType<typeof facts>).counts };
    return { version: 2, kind: "next-ten-admitted-browser-reply", payload, admission: ref("a"),
    producer: { path: root + "next-ten-registry-authorities-v2/" + "c".repeat(32) + ".before.json", sha256: "c".repeat(64) }, registrySha256: "d".repeat(64), entry: ref("b"), entryProjection };
  };
  it("unwraps unchanged bind/attest/readback schemas and preserves v1 directly", () => {
    const scope = { actorUserId: id(4), actorId: id(5), tenantId: id(6), venueId: id(7) };
    const bind = { ...preview, scope, user: { email: "synthetic@fixture.terroir.test", password: "synthetic-unlogged-only" }, longLabel: "x".repeat(80), scenario: {}, before: facts() };
    expect(driverReply(bindSchema, 2, envelope(bind)).payload).toEqual(bind);
    expect(driverReply(previewSchema, 2, envelope(preview)).payload).toEqual(preview);
    expect(driverReply(readbackSchema, 2, envelope({ ...preview, after: facts() })).payload.after).toEqual(facts());
    expect(driverReply(previewSchema, 1, preview)).toEqual({ payload: preview, continuity: null, entry: null, entryProjection: null });
  });
  it("refuses v1 fallback, wrong typed fields, foreign refs and stale evidence", () => {
    const base = envelope(preview);
    for (const value of [preview, { ...base, version: true }, { ...base, version: 1 }, { ...base, extra: true },
      { ...base, registrySha256: "foreign" }, { ...base, payload: { ...preview, unexpected: true } },
      { ...base, admission: { ...base.admission, path: "/tmp/foreign/admission.json" } },
      { ...base, producer: { ...base.producer, path: base.producer.path.replace(".before", ".published") } },
      { ...base, entry: base.admission }, { ...base, entryProjection: { ...base.entryProjection, action: "readback" } },
      { ...base, entryProjection: { ...base.entryProjection, binding: { ...preview, caseId: id(9) } } },
      { ...base, entryProjection: { ...base.entryProjection, cost: 25 } }]) expect(() => driverReply(previewSchema, 2, value)).toThrow();
    expect(() => driverReply(previewSchema, 1, base)).toThrow();
    const readback = envelope({ ...preview, after: facts() });
    expect(() => driverReply(readbackSchema, 2, { ...readback, entryProjection: { ...readback.entryProjection, counts: { invented: 1 } } })).toThrow();
  });
  it("compares full stable producer refs and wrapper hash, not merely one digest", () => {
    const a = driverReply(previewSchema, 2, envelope(preview)).continuity!;
    expect(sameBrowserContinuity(a, { ...a })).toBe(true);
    for (const b of [{ ...a, registrySha256: "e".repeat(64) }, { ...a, admission: ref("e") },
      { ...a, admission: { ...a.admission, sha256: "e".repeat(64) } },
      { ...a, producer: { ...a.producer, sha256: "e".repeat(64) } }]) expect(sameBrowserContinuity(a, b)).toBe(false);
  });
});
