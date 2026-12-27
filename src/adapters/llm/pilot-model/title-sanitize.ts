import { canonicalId } from "@/domains/agents/context";
import type { AllowedDataClass } from "./policy";
import type { RefRegistry } from "./ref-map";

const UUID_GLOBAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MAX_ARRAY_ITEMS = 40;

export type Scrubber = (text: string, maxLen?: number) => string;
export type Obj = Record<string, unknown>;

const TOOL_DATA_CLASS: Readonly<Record<string, AllowedDataClass>> = {
  catalog_search: "catalog_summary",
  "catalog.find": "catalog_summary",
  stock_on_hand: "stock_summary",
  explain_variance: "stock_summary",
  describe_entity: "stock_summary",
  screen_describe_entity: "stock_summary",
  bottle_history: "stock_summary",
  recent_receiving: "stock_summary",
  receiving_recent: "stock_summary",
  find_wines: "wine_facts",
  losses_summary: "stock_summary",
  open_bottle_age: "stock_summary",
  venue_overview: "stock_summary",
  venue_places: "stock_summary",
  venue_settings: "stock_summary",
};

export const DENIED_FACT_LABEL_TOKENS = [
  "cost", "price", "invoice", "supplier", "sourceref", "sourcereference",
  "receiptref", "margin", "markup", "email", "phone", "address", "secret", "token",
];

const SAFE_RECEIPT_DATE = /^Receipt received (\d{4}-\d{2}-\d{2} UTC)(?: · [0-9a-f]{8})?$/i;
const PRIVATE_TITLE_PATTERNS = [
  /\b(?:supplier\s+)?invoice\b(?:\s*(?:#|:|-|no\.?|num\.?|ref\.?)?\s*[a-z0-9._/-]*)?/gi,
  /\binv\s*(?:#|:|-|no\.?)\s*[a-z0-9._/-]+/gi,
  /\bsupplier\b\s*(?:#|:|-|ref\.?|id|name)?\s*[^·|,;)\]]+/gi,
  /\b(?:purchase\s+order\s*(?:#|:|-|no\.?)?\s*[a-z0-9._/-]+|po\s*(?:#|:|-|no\.?)\s*[a-z0-9._/-]+)/gi,
  /\b(?:receipt|rcpt)\b(?:\s*(?:#|:|-|no\.?|num\.?|ref\.?|id)?\s*(?!received\b)[a-z0-9][a-z0-9._/-]*)?/gi,
  /\b(?:source\s*ref|ref)\s*(?:#|:|=|-)\s*(?!ref_\d+\b)[a-z0-9._/-]+/gi,
  /\b(?:unit\s+|landed\s+|wholesale\s+)?(?:cost|price|total|subtotal|margin|markup)\b\s*(?::|=|of|is)?\s*(?:[$€£¥]|USD|EUR|GBP|CAD|AUD|JPY|KWD)?\s*[-−]?\s*(?!\d+(?:er|e|ème|st|nd|rd|th)\b)\d[\d,]*(?:\.\d+)?(?:\s*(?:USD|EUR|GBP|CAD|AUD|JPY|KWD|cents))?(?:\s*\/\s*[a-z]+)?/gi,
  /(?:[-−]?[$€£¥]\s*[-−]?\s*\d[\d,]*(?:\.\d+)?(?:\s*\/\s*[a-z]+)?|\b(?:USD|EUR|GBP|CAD|AUD|JPY|KWD)\s*[-−]?\s*\d[\d,]*(?:\.\d+)?(?:\s*\/\s*[a-z]+)?|\b\d[\d,]*(?:\.\d+)?\s*(?:USD|EUR|GBP|CAD|AUD|JPY|KWD|cents)\b)/gi,
  // A phone number, and a record id pasted without its hyphens.
  /(?:(?<!\d)\+?\d{1,3}[ .-])?(?:\(\d{3}\) ?|\b\d{3}[ .-])\d{3}[ .-]\d{4}\b|\+\d{8,15}\b/g,
  /\b[0-9a-f]{32}\b/gi,
];

export const isRecord = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** The rows of a list that may be sent: its first ones. `overLongLists` says when that left any out. */
export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, MAX_ARRAY_ITEMS) : []);
/** The same for a list written oldest first: its newest rows, still in order. */
export const latestOf = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(-MAX_ARRAY_ITEMS) : []);
/** Every row, sent or not. Tokens are given out from these, so a token never depends on how much was cut. */
export const everyRow = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Lists that are never sent, whatever their length. The app withholds them on purpose, so they cut nothing short. */
const NEVER_SENT = new Set(["costs"]);
/**
 * For the ops tools, whose figures are totals read in full, a citation list names records for the model to cite:
 * cutting one short loses no figure, so its length never marks the result cut.
 */
export const NEVER_SENT_OR_CITATIONS: ReadonlySet<string> = new Set([...NEVER_SENT, "evidenceIds"]);

/** True when any list in a tool result that is sent, however deep, has more rows than are sent. */
export function overLongLists(v: unknown, skip: ReadonlySet<string> = NEVER_SENT): boolean {
  if (Array.isArray(v)) return v.length > MAX_ARRAY_ITEMS || v.some((item) => overLongLists(item, skip));
  return isRecord(v) && Object.entries(v).some(([key, value]) => !skip.has(key) && overLongLists(value, skip));
}

export function requiredDataClassForTool(toolName: string): AllowedDataClass | null {
  return TOOL_DATA_CLASS[toolName.trim()] ?? null;
}

export function isToolPermitted(toolName: string | undefined, allowed: ReadonlySet<AllowedDataClass>): boolean {
  if (!toolName) return false;
  const required = requiredDataClassForTool(toolName);
  return required !== null && allowed.has(required);
}

/** Strips private receipt refs, supplier invoices, and cost fields from titles. */
export function sanitizePrivateTitle(text: string, isDelivery = false): string {
  const trimmed = text.trim();
  if (isDelivery) {
    const safeMatch = SAFE_RECEIPT_DATE.exec(trimmed);
    return safeMatch ? `Delivery receipt (${safeMatch[1]})` : "Delivery receipt";
  }
  if (/^Receipt\s+(?!received\s+\d{4}-\d{2}-\d{2}\b)/i.test(trimmed)) return "Delivery receipt";
  let cleaned = trimmed;
  for (const pattern of PRIVATE_TITLE_PATTERNS) cleaned = cleaned.replace(pattern, "");
  cleaned = cleaned
    .replace(/\(\s*[,;·-]*\s*\)/g, "")
    .replace(/\[\s*[,;·-]*\s*\]/g, "")
    .replace(/(?:\s*[·|]\s*){2,}/g, " · ")
    // A leading minus belongs to a name such as "-1 Cellar".
    .replace(/^(?:[\s·|,;:]|-(?!\d))+|[\s·|,;:-]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || "Untitled";
}

export function registerId(v: unknown, registry: RefRegistry, privateIds: ReadonlySet<string>): void {
  if (typeof v !== "string" || v.trim().length === 0) return;
  const canon = canonicalId(v.trim());
  if (!privateIds.has(canon)) registry.register(canon);
}

export function registerEvidenceIds(v: unknown, registry: RefRegistry, privateIds: ReadonlySet<string>): void {
  for (const item of everyRow(v)) {
    if (typeof item !== "string") continue;
    for (const match of item.matchAll(UUID_GLOBAL)) {
      const canon = canonicalId(match[0]);
      if (!privateIds.has(canon)) registry.register(canon);
    }
  }
}

export function copyRef(out: Obj, src: Obj, key: string, registry: RefRegistry): void {
  const val = src[key];
  if (typeof val !== "string") return;
  const token = registry.lookupToken(val);
  if (token) out[key] = token;
}

export function copyPrimitive(out: Obj, src: Obj, key: string, scrub: Scrubber, allowNull = false): void {
  const val = src[key];
  if (val === null) {
    if (allowNull) out[key] = null;
    return;
  }
  if (typeof val === "boolean") out[key] = val;
  else if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
  else if (typeof val === "string") out[key] = scrub(val);
}

export function copyEvidenceIds(out: Obj, src: Obj, scrub: Scrubber): void {
  if (!Array.isArray(src.evidenceIds)) return;
  out.evidenceIds = asArray(src.evidenceIds)
    .filter((item): item is string => typeof item === "string")
    .map((item) => scrub(item));
}
