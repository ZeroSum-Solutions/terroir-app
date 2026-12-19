/**
 * One plain JSON snapshot of a value from outside the turn (a model step, a
 * tool result), or null when the value is not plain JSON data.
 *
 * The snapshot is built once, from own enumerable DATA properties read through
 * their descriptors, and the source is never read again. The turn then uses
 * that same snapshot for validation, the transcript and the tool call, so a
 * getter, a proxy or a `toJSON` cannot make the three disagree.
 *
 * Plain JSON data means null, booleans, strings, finite numbers, arrays and
 * objects of those, no cycles, at most `MAX_DEPTH` levels. Refused, so the
 * caller treats the value as a fault:
 * - functions, symbols, bigint, undefined (anywhere), NaN and Infinity;
 * - accessor properties (getters and setters), and symbol keys;
 * - anything with a `toJSON`, own or inherited, enumerable or not;
 * - objects whose prototype is not `Object.prototype` or null (Date, Map and
 *   class instances);
 * - arrays that are not plain: a subclass, a hole, or any property besides the
 *   indices and `length`;
 * - an own `__proto__` key (refused rather than copied, so a snapshot can never
 *   change a prototype or carry a key that reads differently once parsed).
 * Non-enumerable data properties of an object are left out, as JSON does.
 * Negative zero becomes 0, so the tool gets exactly what the transcript shows.
 *
 * Budgets, checked while the copy is built so the work itself stops early:
 * - `MAX_NODES` values and keys in all, every inspected key counted, hidden
 *   ones too (a subtree shared many times counts every time it is reached,
 *   so a small shared graph cannot expand);
 * - `MAX_SIZE` UTF-16 code units of strings and keys in all (about the length
 *   of the JSON text; a UTF-8 encoding is at most three times this);
 * - `MAX_ARRAY_LENGTH` entries per array, read from `length` before any entry
 *   or key list is touched.
 * They fit a full tool result of `TOOL_EVIDENCE_CEILING` short references
 * (about 90,000 nodes with keys); long references reach `MAX_SIZE` first.
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export const MAX_DEPTH = 64;
export const MAX_NODES = 100_000;
export const MAX_SIZE = 2_000_000;
export const MAX_ARRAY_LENGTH = 10_000;
const INVALID = Symbol("invalid");
type Copy = JsonValue | typeof INVALID;
/** What is left of one snapshot's budgets. */
type Walk = { ancestors: Set<object>; nodes: number; size: number };

/** Spends `nodes` and `size` from the walk; false once either budget is gone. */
function spend(walk: Walk, nodes: number, size: number): boolean {
  walk.nodes -= nodes;
  walk.size -= size;
  return walk.nodes >= 0 && walk.size >= 0;
}

function copyArray(value: object, walk: Walk, depth: number): Copy {
  if (Object.getPrototypeOf(value) !== Array.prototype) return INVALID;
  const length: unknown = Reflect.getOwnPropertyDescriptor(value, "length")?.value;
  if (typeof length !== "number" || length > MAX_ARRAY_LENGTH || length > walk.nodes) return INVALID;
  if (Reflect.ownKeys(value).length !== length + 1) return INVALID;
  const out: JsonValue[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return INVALID;
    const child = copy(descriptor.value, walk, depth + 1);
    if (child === INVALID) return INVALID;
    out.push(child);
  }
  return out;
}

function copyObject(value: object, walk: Walk, depth: number): Copy {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return INVALID;
  const keys = Reflect.ownKeys(value);
  if (keys.length > walk.nodes) return INVALID;
  const out: { [key: string]: JsonValue } = {};
  for (const key of keys) {
    if (typeof key !== "string" || key === "__proto__") return INVALID;
    // Every inspected key is charged, hidden or not, so the budget bounds the work done and not only the data kept.
    if (!spend(walk, 1, key.length)) return INVALID;
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return INVALID;
    if (!descriptor.enumerable) continue;
    const child = copy(descriptor.value, walk, depth + 1);
    if (child === INVALID) return INVALID;
    out[key] = child;
  }
  return out;
}

function copy(value: unknown, walk: Walk, depth: number): Copy {
  if (!spend(walk, 1, typeof value === "string" ? value.length : 0)) return INVALID;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return !Number.isFinite(value) ? INVALID : value === 0 ? 0 : value;
  if (typeof value !== "object" || depth >= MAX_DEPTH || walk.ancestors.has(value) || "toJSON" in value) return INVALID;
  walk.ancestors.add(value);
  try {
    return Array.isArray(value) ? copyArray(value, walk, depth) : copyObject(value, walk, depth);
  } finally {
    walk.ancestors.delete(value);
  }
}

export function jsonSnapshot(value: unknown): { value: JsonValue; text: string } | null {
  try {
    const snapshot = copy(value, { ancestors: new Set(), nodes: MAX_NODES, size: MAX_SIZE }, 0);
    if (snapshot === INVALID) return null;
    return { value: snapshot, text: JSON.stringify(snapshot) };
  } catch {
    return null;
  }
}
