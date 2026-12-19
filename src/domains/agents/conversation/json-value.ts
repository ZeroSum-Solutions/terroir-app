/**
 * JSON text for a value that is plain JSON data, or null when it is not.
 *
 * `JSON.stringify` silently drops function-valued and undefined properties and
 * turns non-finite numbers into null, so a tool answering `{ data: () => 6 }`
 * would read as an empty success. Plain JSON here means: null, booleans,
 * strings, finite numbers, arrays and plain objects of those, no cycles, at
 * most `MAX_DEPTH` levels. Functions, symbols, bigint, undefined (anywhere),
 * non-finite numbers, class instances (Date, Map and the like) and cycles are
 * refused, and the caller treats that as a fault.
 */
const MAX_DEPTH = 64;

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isJsonValue(value: unknown, ancestors: Set<object>, depth: number): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth >= MAX_DEPTH || ancestors.has(value)) return false;
  if (!Array.isArray(value) && !isPlainObject(value)) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  ancestors.add(value);
  try {
    const children = Array.isArray(value) ? Array.from(value) : Object.values(value);
    return children.every((child) => isJsonValue(child, ancestors, depth + 1));
  } finally {
    ancestors.delete(value);
  }
}

export function jsonText(value: unknown): string | null {
  try {
    if (!isJsonValue(value, new Set(), 0)) return null;
    return JSON.stringify(value);
  } catch {
    return null;
  }
}
