import { describe, expect, it } from "vitest";

import { canonicalCorrectionPayload } from "@/domains/pilot/receiving/correct";
import { hashCanonicalPayload, serializeCanonicalPayload, type CanonicalJson } from "@/domains/pilot/receiving/canonical-json";
import { canonicalPayloadHash, parseReceiveCommand } from "@/domains/pilot/receiving/receipt-command";
import { id, scope } from "./fixtures.test-helper";
import { operationAnswerSchema, operationLookupSchema } from "./operation-lookup";
import vectors from "./operation-lookup.vectors.json";

const recorded = { version: 1, status: "recorded", kind: "physical_service", recordedAt: "2026-12-20T18:00:00.000001Z", payloadSha256: "ab".repeat(32) };
const nothing = { version: 1, status: "not_recorded_yet" };

describe("the answer about one operation key", () => {
  it("takes the two answers as they are", () => {
    expect(operationAnswerSchema.parse(recorded)).toEqual(recorded);
    expect(operationAnswerSchema.parse(nothing)).toEqual(nothing);
  });
  it.each<[string, unknown]>([
    ["nothing", null], ["an empty object", {}], ["another version", { ...nothing, version: 2 }], ["another status", { version: 1, status: "failed" }],
    ["a record without its digest", { ...recorded, payloadSha256: undefined }], ["a short digest", { ...recorded, payloadSha256: "ab" }],
    ["a digest in capitals", { ...recorded, payloadSha256: "AB".repeat(32) }], ["a kind nobody writes at a venue", { ...recorded, kind: "personal_receive" }],
    ["batch setup, closed by 0184", { ...recorded, kind: "physical_materialize_batch" }], ["a batch move, closed by 0184", { ...recorded, kind: "venue_sealed_batch_move" }],
    ["a time without a zone", { ...recorded, recordedAt: "2026-12-20T18:00:00" }], ["more than was asked for", { ...recorded, result: {} }],
    ["a missing entry with a time", { ...nothing, recordedAt: recorded.recordedAt }],
  ])("refuses %s", (_name, value) => {
    expect(operationAnswerSchema.safeParse(value).success).toBe(false);
  });
  it("carries whose question it was and which key", () => {
    const body = { version: 1, actorUserId: id(90), scope, operationKey: id(10), answer: recorded };
    expect(operationLookupSchema.parse(body)).toEqual(body);
    expect(operationLookupSchema.safeParse({ ...body, operationKey: undefined }).success).toBe(false);
  });
});

/** Stored requests and their digests, copied from Postgres 17 after the real write commands ran on synthetic stock. */
describe("the digest proves it is the same entry", () => {
  type Stored = [number, string, string, string, Record<string, CanonicalJson>];
  const stored = (name: string) => {
    const found = vectors.find((vector) => vector.name === name);
    if (!found) throw new Error(`no vector: ${name}`);
    const [, businessId, venueId, actorId, command] = JSON.parse(found.stored) as Stored;
    return { sha256: found.sha256, businessId, venueId, actorId, command };
  };
  it.each(vectors)("the app makes Postgres' digest for: $name", ({ stored: text, sha256 }) => {
    const payload = JSON.parse(text) as CanonicalJson;
    expect(serializeCanonicalPayload(payload)).toBe(text);
    expect(hashCanonicalPayload(payload)).toBe(sha256);
  });
  it.each(["receive", "receive with cost"])("from the receiving form's own command: %s", (name) => {
    const { command, sha256, ...who } = stored(name);
    const cost = command.cost as { cost_minor: string; currency: string } | null;
    const sent = parseReceiveCommand({ ...who, operationKey: id(10), approvalId: command.approval_id, packageId: command.package_id,
      packageCount: Number(command.package_count), packageVolumeMl: 375, unitKind: "package", sourceRef: command.source_ref,
      cost: cost && { costMinor: cost.cost_minor, currency: cost.currency } });
    expect(canonicalPayloadHash(sent)).toBe(sha256);
    expect(canonicalPayloadHash({ ...sent, packageCount: sent.packageCount + 1 })).not.toBe(sha256);
  });
  it("from the correction form's own command", () => {
    const { command, sha256, ...who } = stored("reverse");
    expect(hashCanonicalPayload(canonicalCorrectionPayload({ ...who, operationKey: id(10), receiptId: String(command.receipt_id),
      reason: String(command.reason), sourceRef: String(command.source_ref) }, who.actorId))).toBe(sha256);
  });
});
