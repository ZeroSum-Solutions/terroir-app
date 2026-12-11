import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { ReceivingError } from "./errors";
import { serializeCanonicalPayload } from "./canonical-json";
import {
  canonicalPayload,
  canonicalPayloadHash,
  parseReceiveCommand,
} from "./receipt-command";

const BASE = {
  actorId: "44444444-4444-4444-8444-444444444444",
  businessId: "11111111-1111-4111-8111-111111111111",
  venueId: "22222222-2222-4222-8222-222222222222",
  operationKey: "55555555-5555-4555-8555-555555555555",
  approvalId: "aaaaaaaa-0000-4000-8000-000000000001",
  packageId: "bbbbbbbb-0000-4000-8000-000000000001",
  packageCount: 6,
  packageVolumeMl: 750,
  unitKind: "package",
  sourceRef: "INV-2026-0912",
} as const;

function expectInvalid(input: unknown): ReceivingError {
  try {
    parseReceiveCommand(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ReceivingError);
    return error as ReceivingError;
  }
  throw new Error("expected the command to be rejected");
}

describe("parseReceiveCommand", () => {
  it("accepts a well-formed receive command", () => {
    const command = parseReceiveCommand(BASE);

    expect(command.packageCount).toBe(6);
    expect(command.unitKind).toBe("package");
    expect(command.cost).toBeNull();
  });

  it("accepts a cost expressed in minor units with an ISO currency", () => {
    const command = parseReceiveCommand({ ...BASE, cost: { costMinor: "0", currency: "USD" } });

    expect(command.cost).toEqual({ costMinor: "0", currency: "USD" });
  });

  it("accepts the largest PostgreSQL bigint cost", () => {
    const command = parseReceiveCommand({ ...BASE, cost: { costMinor: "9223372036854775807", currency: "USD" } });

    expect(command.cost?.costMinor).toBe("9223372036854775807");
  });

  it.each([
    ["a fractional package count", { packageCount: 1.5 }],
    ["a zero package count", { packageCount: 0 }],
    ["a negative package count", { packageCount: -3 }],
    ["a package count above the ledger's int4 ceiling", { packageCount: 2_147_483_648 }],
    ["a non-finite package count", { packageCount: Number.POSITIVE_INFINITY }],
    ["a volume below the ledger's minimum", { packageVolumeMl: 49 }],
    ["a volume above the ledger's maximum", { packageVolumeMl: 30_001 }],
    ["an unsupported unit", { unitKind: "bottle" }],
    ["an untrimmed source reference", { sourceRef: " INV-1 " }],
    ["a control character in the source reference", { sourceRef: "INV\n1" }],
    ["a C1 control character in the source reference", { sourceRef: "INV\u0085" }],
    ["a lone surrogate in the source reference", { sourceRef: "INV\ud83c" }],
    ["a source reference of 401 characters", { sourceRef: "\u{1f377}".repeat(401) }],
    ["an empty source reference", { sourceRef: "" }],
    ["a source reference over 400 characters", { sourceRef: "x".repeat(401) }],
    ["a malformed operation key", { operationKey: "not-a-uuid" }],
    ["a malformed approval id", { approvalId: "42" }],
    ["a lower-case currency", { cost: { costMinor: "100", currency: "usd" } }],
    ["a fractional cost", { cost: { costMinor: "10.5", currency: "USD" } }],
    ["a negative cost", { cost: { costMinor: "-1", currency: "USD" } }],
    ["a cost above PostgreSQL bigint max", { cost: { costMinor: "9223372036854775808", currency: "USD" } }],
    ["a cost beyond nineteen digits", { cost: { costMinor: "1".repeat(20), currency: "USD" } }],
    ["a leading-zero cost", { cost: { costMinor: "01", currency: "USD" } }],
    ["an unexpected extra key", { note: "please hurry" }],
  ])("rejects %s with the ledger's invalid-command code", (_label, patch) => {
    const error = expectInvalid({ ...BASE, ...patch });

    expect(error.code).toBe("STOCK_COMMAND_INVALID");
    expect(error.sqlState).toBe("22023");
  });

  it("rejects a non-object command", () => {
    expect(expectInvalid(null).code).toBe("STOCK_COMMAND_INVALID");
  });
});

describe("canonicalPayload", () => {
  it("mirrors the ledger's payload array and normalized command shape", () => {
    const command = parseReceiveCommand(BASE);

    expect(canonicalPayload(command)).toEqual([
      1,
      BASE.businessId,
      BASE.venueId,
      BASE.actorId,
      {
        version: 1,
        kind: "receive",
        source_ref: "INV-2026-0912",
        approval_id: BASE.approvalId,
        package_id: BASE.packageId,
        package_count: "6",
        cost: null,
      },
    ]);
  });

  it("serializes with the ledger's jsonb key ordering and spacing", () => {
    const command = parseReceiveCommand(BASE);

    expect(serializeCanonicalPayload(canonicalPayload(command))).toBe(
      `[1, "${BASE.businessId}", "${BASE.venueId}", "${BASE.actorId}", `
      + '{"cost": null, "kind": "receive", "version": 1, '
      + `"package_id": "${BASE.packageId}", "source_ref": "INV-2026-0912", `
      + `"approval_id": "${BASE.approvalId}", "package_count": "6"}]`,
    );
  });

  it("escapes quotes and control characters in the source reference", () => {
    const serialized = serializeCanonicalPayload(["a\"b\\c\td"]);

    expect(serialized).toBe('["a\\"b\\\\c\\td"]');
  });
});

describe("canonicalPayloadHash", () => {
  it("is the sha256 of the canonical serialization", () => {
    const command = parseReceiveCommand(BASE);
    const expected = createHash("sha256")
      .update(serializeCanonicalPayload(canonicalPayload(command)), "utf8")
      .digest("hex");

    expect(canonicalPayloadHash(command)).toBe(expected);
    expect(canonicalPayloadHash(command)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("matches an independently computed digest for the reference command", () => {
    expect(canonicalPayloadHash(parseReceiveCommand(BASE))).toBe("f5de3d1f2af77af3f98037c94d4e860cd7cf07af05743beb14564f3fc5316766");
  });

  it("is independent of the order the caller wrote the command's keys in", () => {
    const shuffled = parseReceiveCommand({
      sourceRef: BASE.sourceRef,
      packageVolumeMl: BASE.packageVolumeMl,
      unitKind: BASE.unitKind,
      packageCount: BASE.packageCount,
      packageId: BASE.packageId,
      approvalId: BASE.approvalId,
      operationKey: BASE.operationKey,
      venueId: BASE.venueId,
      businessId: BASE.businessId,
      actorId: BASE.actorId,
    });

    expect(canonicalPayloadHash(shuffled)).toBe(canonicalPayloadHash(parseReceiveCommand(BASE)));
  });

  it("ignores the operation key, which binds the payload rather than joining it", () => {
    const other = parseReceiveCommand({ ...BASE, operationKey: "66666666-6666-4666-8666-666666666666" });

    expect(canonicalPayloadHash(other)).toBe(canonicalPayloadHash(parseReceiveCommand(BASE)));
  });

  it.each([
    ["quantity", { packageCount: 7 }],
    ["source reference", { sourceRef: "INV-2026-0913" }],
    ["venue", { venueId: "77777777-7777-4777-8777-777777777777" }],
    ["actor", { actorId: "88888888-8888-4888-8888-888888888888" }],
    ["cost", { cost: { costMinor: "100", currency: "USD" } }],
  ])("changes when the %s changes", (_label, patch) => {
    const changed = parseReceiveCommand({ ...BASE, ...patch });

    expect(canonicalPayloadHash(changed)).not.toBe(canonicalPayloadHash(parseReceiveCommand(BASE)));
  });

  it("ignores the reviewed volume echo, which the ledger derives from the package", () => {
    const changed = parseReceiveCommand({ ...BASE, packageVolumeMl: 1500 });

    expect(canonicalPayloadHash(changed)).toBe(canonicalPayloadHash(parseReceiveCommand(BASE)));
  });
});
