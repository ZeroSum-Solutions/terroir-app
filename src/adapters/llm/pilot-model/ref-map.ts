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
  freeze(): TurnRefMap;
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
    freeze(): TurnRefMap {
      return Object.freeze({ tokenToId, idToToken, entries: Object.freeze([...entries]) });
    },
  };
}

function resolveStringRef(value: string, refMap: TurnRefMap, isIdField: boolean): string {
  const replaced = value.replace(REF_TOKEN_GLOBAL, (token) => {
    const resolved = refMap.tokenToId.get(token);
    if (!resolved) throw new UnknownTurnRefError(token);
    return resolved;
  });
  if (isIdField && UUID_EXACT.test(replaced) && !refMap.idToToken.has(canonicalId(replaced))) {
    throw new UnknownTurnRefError(replaced, "Raw entity UUID not authorized in this turn");
  }
  return replaced;
}

/**
 * Recursively maps turn-local `ref_N` tokens back to authorized canonical IDs
 * before tool or proposal dispatch. Throws `UnknownTurnRefError` on any
 * unknown reference token or unauthorized raw UUID in an ID field.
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
