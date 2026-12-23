import { privateCostRecordSchema, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import type { LookupCandidateView } from "./receiving-api";

/** Synthetic ids only. */
export const testId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const testScope = { actorUserId: testId(1), businessId: testId(2), venueId: testId(3), businessName: "Business", venueName: "Venue", role: "owner" };
export const testPartition = { actorUserId: testScope.actorUserId, businessId: testScope.businessId, venueId: testScope.venueId };
export const testWine = (n: number, wineName: string): LookupCandidateView => ({ approvalId: testId(100 + n), packageId: testId(200 + n), producerName: "Producer", wineName,
  vintageKind: "unknown", vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: wineName.toLowerCase() });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const key = (submission: unknown) => String((submission as { operationKey?: unknown } | undefined)?.operationKey);
export type CostWrite = { action: "save" | "prepare" | "abandon"; id: string; expectedRevision: number; draft?: unknown; submission?: unknown };

/**
 * A stand-in for the receiving routes that keeps to the rules of the cost tables: one open cost per person and venue,
 * and no write over a revision the caller hasn't seen. Its ledger takes one key once: a cost can't be tied to a used key or
 * dropped after its receipt went in, and a receipt without the cost is refused once a cost is tied to its key. `write` is also how a test plays the other window.
 */
export function receivingServer() {
  const records = new Map<string, PrivateCostRecord>(), ledger = new Map<string, { receiptId: string; canonical: string }>();
  const reserved = (key: unknown) => [...records.values()].find((record) => ["prepared", "recorded"].includes(record.state) && record.submission?.operationKey === key);
  const server = {
    records, ledger, writes: [] as CostWrite[], submissions: [] as Record<string, unknown>[], costAllowed: true,
    /** Called before a request is answered. A returned response is sent instead, and nothing happens on the server. */
    before: null as null | ((path: string, body: Record<string, unknown> | null) => Response | undefined | Promise<Response | undefined>),
    wines: { red: testWine(1, "Red"), white: testWine(2, "White") },
    open: () => [...records.values()].find((record) => record.state === "draft" || record.state === "prepared") ?? null,
    write(command: CostWrite): PrivateCostRecord | null {
      const old = records.get(command.id), seen = old && old.revision === command.expectedRevision;
      let next: unknown = null;
      if (!old) { if (command.action !== "save" || command.expectedRevision !== 0 || server.open()) return null; next = { version: 1, id: command.id, revision: 1, state: "draft", scope: testPartition, draft: command.draft, submission: null }; }
      else if (command.action === "save" && old.state === "draft" && JSON.stringify(old.draft) === JSON.stringify(command.draft)) return old;
      else if (!seen || old.state !== "draft" && !(command.action === "abandon" && old.state === "prepared")) return null;
      else if (command.action === "prepare" && (ledger.has(key(command.submission)) || reserved(key(command.submission)))) return null;
      else if (command.action === "abandon" && old.submission && ledger.has(old.submission.operationKey)) return null;
      else next = { ...old, revision: old.revision + 1, ...(command.action === "save" ? { draft: command.draft } : command.action === "prepare" ? { state: "prepared", submission: command.submission } : { state: "abandoned", submission: null }) };
      const record = privateCostRecordSchema.parse(next); records.set(record.id, record); return record;
    },
    async fetch(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
      const url = new URL(String(raw), "http://localhost"), path = url.pathname.replace("/api/pilot/receiving", ""), body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      if (path === "/cost-draft" && body) server.writes.push(body as CostWrite);
      if (path === "" && body) server.submissions.push(body);
      const instead = await server.before?.(path, body); if (instead) return instead;
      if (path.endsWith("/catalog")) return answer({ scope: testScope });
      if (path === "/cost-permission") return answer({ scope: testPartition, canEnterAndViewCost: server.costAllowed });
      if (path === "/cost-draft") {
        const id = url.searchParams.get("id");
        const record = body ? server.write(body as CostWrite) : id ? records.get(id) ?? null : server.open();
        return body && !record ? answer({ message: "The saved receiving review changed. Reload it before continuing." }, 409) : answer({ scope: testPartition, record });
      }
      if (path === "/lookup") {
        const words = (url.searchParams.get("q") ?? "").toLowerCase(), { red, white } = server.wines;
        const exact = words.includes("white") ? white : words.includes("red") ? red : null;
        return answer({ scope: testScope, result: exact ? { kind: "exact", confirmable: true, candidate: exact }
          : { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [red, white], totalCandidates: 2 } });
      }
      if (path === "" && body) {
        const reference = body.costRecord as { id: string } | undefined, record = reference ? records.get(reference.id) : null;
        const canonical = JSON.stringify(receiptSubmissionSchema.parse(body)), operationKey = String(body.operationKey), taken = ledger.get(operationKey);
        if (taken ? taken.canonical !== canonical : reserved(operationKey)?.id !== reference?.id) return answer({ code: "stock_operation_conflict", message: "This receipt was already used for other details." }, 409);
        if (!taken) ledger.set(operationKey, { receiptId: testId(900 + server.submissions.length), canonical });
        if (record) records.set(record.id, { ...record, state: "recorded" });
        return answer({ scope: testScope, status: "committed", canonicalSubmission: canonical,
          receipt: { operationKey, receiptId: ledger.get(operationKey)!.receiptId, committedAt: "2026-10-14T00:00:00Z" }, balance: null });
      }
      return answer({}, 503);
    },
  };
  return server;
}
/** The ledger's proof that nothing is in stock under the key: the wine's approval was withdrawn. */
export const approvalGone = () => answer({ code: "stock_approval_unavailable", message: "Receiving is unavailable." }, 503);
export const unavailable = () => answer({}, 503);
