import { z } from "zod";

import type { CanonicalJson } from "./canonical-json";
import { hashCanonicalPayload } from "./canonical-json";
import { ReceivingError } from "./errors";
import { isLedgerText } from "./text-rules";

/**
 * Acceptance case 2: the receive command and its canonical payload hash.
 *
 * The schema reproduces the validation `public.pilot_commit_receipt` performs
 * on its `p_command` argument (0153_stock_ledger.sql): whole packages inside
 * int4, a trimmed control-character-free source reference, minor-unit cost as a
 * digit string with an ISO-4217 currency, and no key the ledger would not
 * accept. Every rejection carries STOCK_COMMAND_INVALID / SQLSTATE 22023, the
 * code the database raises for the same input.
 *
 * The canonical payload mirrors the ledger's
 * `jsonb_build_array(1, business, venue, actor, normalized_command)` and is
 * serialized the way Postgres renders jsonb — object keys ordered by length
 * then bytewise, `", "` and `": "` separators — so the digest is intended to
 * equal the ledger's `payload_sha256`. That parity is by construction and has
 * not been checked against a running database (this slice touches no service).
 */

const UUID = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
);

const POSTGRES_BIGINT_MAX = BigInt("9223372036854775807");
const POSTGRES_BIGINT_TEXT = /^(0|[1-9][0-9]{0,18})$/;

/**
 * `receipts.source_ref`: btrim-stable, 1..400 characters, no control
 * character, encodable as UTF-8. text-rules.ts explains why each of those
 * differs from the obvious JavaScript equivalent.
 */
const SOURCE_REF = z.string().refine((value) => isLedgerText(value, 400), "source_ref");

/** The ledger's `cost_minor` string and `^[A-Z]{3}$` currency. */
const costSchema = z.strictObject({
  costMinor: z.string()
    .regex(POSTGRES_BIGINT_TEXT)
    .refine((value) => !POSTGRES_BIGINT_TEXT.test(value) || BigInt(value) <= POSTGRES_BIGINT_MAX),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export const receiveCommandSchema = z.strictObject({
  actorId: UUID,
  businessId: UUID,
  venueId: UUID,
  /** The stable client request identifier; `stock_operations.operation_key`. */
  operationKey: UUID,
  approvalId: UUID,
  packageId: UUID,
  /** Whole packages, `receipt_lines.received_packages` (1..2147483647). */
  packageCount: z.number().int().min(1).max(2_147_483_647),
  /**
   * The operator-reviewed volume echo, `receipt_lines.package_volume_ml`
   * (50..30000). The ledger derives the stored value from the package, so this
   * is deliberately absent from the canonical payload.
   */
  packageVolumeMl: z.number().int().min(50).max(30_000),
  /** `stock_accounts.unit_kind`; the pilot ledger admits packages only. */
  unitKind: z.literal("package"),
  sourceRef: SOURCE_REF,
  cost: costSchema.nullish().transform((value) => value ?? null),
});

export type ReceiveCommand = z.infer<typeof receiveCommandSchema>;
export type ReceiveCost = z.infer<typeof costSchema>;

/** Parses a receive command, raising the ledger's code on any violation. */
export function parseReceiveCommand(input: unknown): ReceiveCommand {
  const parsed = receiveCommandSchema.safeParse(input);
  if (!parsed.success) {
    throw new ReceivingError("STOCK_COMMAND_INVALID", { cause: parsed.error });
  }
  return parsed.data;
}

/** The normalized command object the ledger binds into its payload. */
export function canonicalCommand(command: ReceiveCommand): CanonicalJson {
  return {
    version: 1,
    kind: "receive",
    source_ref: command.sourceRef,
    approval_id: command.approvalId.toLowerCase(),
    package_id: command.packageId.toLowerCase(),
    package_count: String(command.packageCount),
    cost: command.cost === null
      ? null
      : { cost_minor: command.cost.costMinor, currency: command.cost.currency },
  };
}

/** `jsonb_build_array(1, owner_tenant_id, venue_id, actor_id, normalized)`. */
export function canonicalPayload(command: ReceiveCommand): CanonicalJson {
  return [
    1,
    command.businessId.toLowerCase(),
    command.venueId.toLowerCase(),
    command.actorId.toLowerCase(),
    canonicalCommand(command),
  ];
}

/**
 * The order-independent digest of the command's canonical payload. Two commands
 * agree exactly when their business, venue, actor and normalized command agree;
 * the operation key binds the payload rather than joining it.
 */
export function canonicalPayloadHash(command: ReceiveCommand): string {
  return hashCanonicalPayload(canonicalPayload(command));
}
