import { createHash } from "node:crypto";

/**
 * Canonical JSON, rendered the way Postgres renders `jsonb::text`.
 *
 * Object keys are ordered by length then bytewise and separated by `", "` and
 * `": "`, so a payload hashed here is intended to equal the
 * `stock_operations.payload_sha256` the ledger computes over the same value
 * (0153_stock_ledger.sql). Parity is by construction and unverified against a
 * running database.
 */

export type CanonicalJson =
  | null
  | boolean
  | number
  | string
  | CanonicalJson[]
  | { [key: string]: CanonicalJson };

/** Postgres jsonb key order: shorter keys first, then bytewise. */
function compareJsonbKeys(left: string, right: string): number {
  if (left.length !== right.length) return left.length - right.length;
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

const STRING_ESCAPES = new Map<string, string>([
  ['"', '\\"'],
  ["\\", "\\\\"],
  ["\b", "\\b"],
  ["\f", "\\f"],
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["\t", "\\t"],
]);

function serializeString(value: string): string {
  let out = '"';
  for (const character of value) {
    const escape = STRING_ESCAPES.get(character);
    const code = character.codePointAt(0) ?? 0;
    if (escape !== undefined) out += escape;
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += character;
  }
  return `${out}"`;
}

/** Renders a canonical value the way Postgres renders `jsonb::text`. */
export function serializeCanonicalPayload(value: CanonicalJson): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return serializeString(value);
  if (Array.isArray(value)) {
    return `[${value.map(serializeCanonicalPayload).join(", ")}]`;
  }
  const entries = Object.keys(value)
    .sort(compareJsonbKeys)
    .map((key) => `${serializeString(key)}: ${serializeCanonicalPayload(value[key])}`);
  return `{${entries.join(", ")}}`;
}

/** sha256 of any canonical payload, matching `stock_operations.payload_sha256`. */
export function hashCanonicalPayload(payload: CanonicalJson): string {
  return createHash("sha256")
    .update(serializeCanonicalPayload(payload), "utf8")
    .digest("hex");
}
