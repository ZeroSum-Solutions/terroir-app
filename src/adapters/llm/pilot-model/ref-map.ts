import { canonicalId } from "@/domains/agents/context";

const UUID_EXACT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_TOKEN_GLOBAL = /\bref_[a-zA-Z0-9_-]+\b/g;

export const ENTITY_ID_KEYS = new Set([
  "id",
  "packageid",
  "wineid",
  "bottleid",
  "lotid",
  "locationid",
  "placeid",
  "parentid",
  "custodylocationid",
  "approvalid",
  "draftid",
  "receiptid",
  "correctsreceiptid",
  "eventid",
  "reverseseventid",
]);

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export class UnknownTurnRefError extends Error {
  readonly code = "unknown_turn_ref" as const;
  readonly token: string;
  constructor(token: string, message = `Unknown turn reference: ${token}`) {
    super(message);
    this.name = "UnknownTurnRefError";
    this.token = token;
  }
}

export type TurnRefEntry = Readonly<{ token: string; rawId: string }>;

export type TurnRefMap = Readonly<{
  tokenToId: ReadonlyMap<string, string>;
  idToToken: ReadonlyMap<string, string>;
  entries: readonly TurnRefEntry[];
}>;

export type RefRegistry = {
  tokenToId: Map<string, string>;
  idToToken: Map<string, string>;
  entries: TurnRefEntry[];
  register(rawId: string): string;
  lookupToken(rawId: string): string | undefined;
};

export function createRefRegistry(): RefRegistry {
  const tokenToId = new Map<string, string>();
  const idToToken = new Map<string, string>();
  const entries: TurnRefEntry[] = [];
  return {
    tokenToId,
    idToToken,
    entries,
    register(rawId: string): string {
      const canon = canonicalId(rawId.trim());
      const existing = idToToken.get(canon);
      if (existing) return existing;
      const token = `ref_${entries.length + 1}`;
      tokenToId.set(token, canon);
      idToToken.set(canon, token);
      entries.push(Object.freeze({ token, rawId: canon }));
      return token;
    },
    lookupToken(rawId: string): string | undefined {
      return idToToken.get(canonicalId(rawId.trim()));
    },
  };
}

/** A token means a record only in an id field. Anywhere else it is text, such as a delivery reference someone really gave. */
function resolveStringRef(value: string, refMap: TurnRefMap, isIdField: boolean): string {
  if (!isIdField) return value;
  const replaced = value.replace(REF_TOKEN_GLOBAL, (token) => {
    const resolved = refMap.tokenToId.get(token);
    if (!resolved) throw new UnknownTurnRefError(token);
    return resolved;
  });
  if (UUID_EXACT.test(replaced) && !refMap.idToToken.has(canonicalId(replaced))) {
    throw new UnknownTurnRefError(replaced, "Raw entity UUID not authorized in this turn");
  }
  return replaced;
}

const mapOf = (entries: readonly TurnRefEntry[]): TurnRefMap => Object.freeze({
    tokenToId: new Map(entries.map((entry) => [entry.token, entry.rawId])),
    idToToken: new Map(entries.map((entry) => [entry.rawId, entry.token])),
    entries: Object.freeze([...entries]),
  });

/** A map that holds only the given tokens. */
export function onlyTokens(tokens: ReadonlySet<string>, registry: RefRegistry): TurnRefMap {
  return mapOf(registry.entries.filter((entry) => tokens.has(entry.token)));
}

/** Adds to `tokens` every token a sent call or result shows as a record: in an id field or among its evidence. */
export function collectShownTokens(value: unknown, tokens: Set<string>, key = ""): void {
  if (typeof value === "string") {
    if (ENTITY_ID_KEYS.has(key) || key === "evidenceids") for (const [token] of value.matchAll(REF_TOKEN_GLOBAL)) tokens.add(token);
    return;
  }
  if (Array.isArray(value)) for (const item of value) collectShownTokens(item, tokens, key);
  else if (typeof value === "object" && value !== null) {
    for (const [name, item] of Object.entries(value)) collectShownTokens(item, tokens, normalizeKey(name));
  }
}

/**
 * Everything shown so far in a turn: what earlier steps showed and what this one
 * does. A token that would now name another record names none.
 */
export function joinRefs(earlier: TurnRefMap | null, now: TurnRefMap): TurnRefMap {
  if (!earlier) return now;
  const before = new Map(earlier.entries.map((entry) => [entry.token, entry.rawId]));
  const clash = (entry: TurnRefEntry) => before.has(entry.token) && before.get(entry.token) !== entry.rawId;
  const clashing = new Set(now.entries.filter(clash).map((entry) => entry.token));
  return mapOf([...earlier.entries, ...now.entries.filter((entry) => !before.has(entry.token))].filter((entry) => !clashing.has(entry.token)));
}

/**
 * Recursively maps the turn-local `ref_N` tokens in ID fields back to authorized
 * canonical IDs before tool or proposal dispatch; every other field is left as it
 * was written. Throws `UnknownTurnRefError` on an unknown reference token or an
 * unauthorized raw UUID in an ID field.
 */
export function resolveTurnRefs<T>(args: T, refMap: TurnRefMap, isIdField = false): T {
  if (typeof args === "string") return resolveStringRef(args, refMap, isIdField) as T;
  if (Array.isArray(args)) return args.map((item) => resolveTurnRefs(item, refMap, isIdField)) as T;
  if (args === null || typeof args !== "object") return args;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    out[key] = resolveTurnRefs(value, refMap, ENTITY_ID_KEYS.has(normalizeKey(key)));
  }
  return out as T;
}
