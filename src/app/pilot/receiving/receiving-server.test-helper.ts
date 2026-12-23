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

export type CostWrite = { action: "save" | "prepare" | "abandon"; id: string; expectedRevision: number; draft?: unknown; submission?: unknown };

/**
 * A stand-in for the receiving routes that keeps to the rules of the cost tables: one open cost per person and venue,
 * and no write over a revision the caller hasn't seen. `write` is also how a test plays the other window.
 */
export function receivingServer() {
  const records = new Map<string, PrivateCostRecord>();
  const server = {
    records, writes: [] as CostWrite[], submissions: [] as Record<string, unknown>[], costAllowed: true,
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
        if (record) records.set(record.id, { ...record, state: "recorded" });
        return answer({ scope: testScope, status: "committed", canonicalSubmission: JSON.stringify(receiptSubmissionSchema.parse(body)),
          receipt: { operationKey: body.operationKey, /* The ledger answers a request it knows with its first receipt. */ receiptId: testId(901 + server.submissions.findIndex((sent) => sent.operationKey === body.operationKey)), committedAt: "2026-10-14T00:00:00Z" }, balance: null });
      }
      return answer({}, 503);
    },
  };
  return server;
}
/** The ledger's proof that nothing is in stock under the key: the wine's approval was withdrawn. */
export const approvalGone = () => answer({ code: "stock_approval_unavailable", message: "Receiving is unavailable." }, 503);
export const unavailable = () => answer({}, 503);
