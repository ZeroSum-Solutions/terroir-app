import { z } from "zod";
import { receivingDraftSchema, receivingScopeSchema, receivingId, reviewedPackageSchema } from "../../src/domains/pilot/receiving/review-draft";
import { deliveryDraftSchema, deliverySubmissionSchema } from "../../src/domains/pilot/receiving/delivery-review";
import { costRecordReferenceSchema } from "../../src/domains/pilot/receiving/cost";
const pointer = z.strictObject({ version: z.literal(1), scope: receivingScopeSchema, id: receivingId, revision: z.number().int().positive(), state: z.enum(["draft", "prepared", "recorded"]) });
const pending = z.strictObject({ version: z.literal(1), scope: receivingScopeSchema, candidate: reviewedPackageSchema, submission: deliverySubmissionSchema });
const refused = z.strictObject({ version: z.literal(1), scope: receivingScopeSchema, keys: z.array(receivingId).max(100) });
const forbidden = new Set(["cost", "costamount", "costcurrency", "costminor", "costconfirmed", "amountminor", "currency", "privatecanonical", "privatecanonicalrequest", "privaterequest", "costdigest", "costsha256"]);
/** Parse escaped and multiply encoded JSON as data. Never include its contents in an error. */
export function privateFree(value: unknown): boolean {
  let nodes = 0;
  const visit = (v: unknown, depth: number): boolean => {
    if (++nodes > 50000 || depth > 20) return false;
    if (typeof v === "string") {
      if (v.length > 1048576) return false;
      const text = v.trim();
      if (/^[\[{"]/.test(text)) {
        try { const decoded: unknown = JSON.parse(text); if (decoded !== v) return visit(decoded, depth + 1); }
        catch { /* Ordinary source text is checked by its strict outer profile. */ }
      }
      return true;
    }
    if (Array.isArray(v)) return v.every(item => visit(item, depth + 1));
    if (v && typeof v === "object") return Object.entries(v).every(([key, item]) => {
      const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (forbidden.has(normalized)) return false;
      if (normalized === "costrecord" && !costRecordReferenceSchema.safeParse(item).success) return false;
      return visit(item, depth + 1);
    });
    return true;
  };
  return visit(value, 0);
}
export function safeReceivingStorage(entries: { key: string; raw: string }[], scope: z.infer<typeof receivingScopeSchema>) {
  if (entries.length > 100) return false;
  const suffix = `${scope.actorUserId}:${scope.businessId}:${scope.venueId}`;
  return entries.every(({ key, raw }) => {
    if (key === "terroir-theme") return raw === "light" || raw === "dark";
    if (raw.length > 1048576) return false;
    try {
      const value: unknown = JSON.parse(raw); if (!privateFree(value)) return false;
      const schema = key === `terroir:receiving:private-record:v1:${suffix}` ? pointer
        : key === `terroir:receiving:draft:v1:${suffix}` ? receivingDraftSchema
        : key === `terroir:receiving:delivery:v1:${suffix}` ? deliveryDraftSchema
        : key === `terroir:pending-receipt:${suffix}` ? pending
        : key === `terroir:refused-receipts:${suffix}` ? refused : null;
      const result = schema?.safeParse(value);
      return !!result?.success && JSON.stringify(result.data.scope) === JSON.stringify(scope);
    } catch { return false; }
  });
}
