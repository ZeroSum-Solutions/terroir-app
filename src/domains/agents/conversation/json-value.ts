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
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const MAX_DEPTH = 64;
const INVALID = Symbol("invalid");
type Copy = JsonValue | typeof INVALID;

function copyArray(value: object, ancestors: Set<object>, depth: number): Copy {
  if (Object.getPrototypeOf(value) !== Array.prototype) return INVALID;
  const length: unknown = Reflect.getOwnPropertyDescriptor(value, "length")?.value;
  if (typeof length !== "number" || Reflect.ownKeys(value).length !== length + 1) return INVALID;
  const out: JsonValue[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return INVALID;
    const child = copy(descriptor.value, ancestors, depth + 1);
    if (child === INVALID) return INVALID;
    out.push(child);
  }
  return out;
}

function copyObject(value: object, ancestors: Set<object>, depth: number): Copy {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return INVALID;
  const out: { [key: string]: JsonValue } = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || key === "__proto__") return INVALID;
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return INVALID;
    if (!descriptor.enumerable) continue;
    const child = copy(descriptor.value, ancestors, depth + 1);
    if (child === INVALID) return INVALID;
    out[key] = child;
  }
  return out;
}

function copy(value: unknown, ancestors: Set<object>, depth: number): Copy {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : INVALID;
  if (typeof value !== "object" || depth >= MAX_DEPTH || ancestors.has(value) || "toJSON" in value) return INVALID;
  ancestors.add(value);
  try {
    return Array.isArray(value) ? copyArray(value, ancestors, depth) : copyObject(value, ancestors, depth);
  } finally {
    ancestors.delete(value);
  }
}

export function jsonSnapshot(value: unknown): { value: JsonValue; text: string } | null {
  try {
    const snapshot = copy(value, new Set(), 0);
    if (snapshot === INVALID) return null;
    return { value: snapshot, text: JSON.stringify(snapshot) };
  } catch {
    return null;
  }
}
