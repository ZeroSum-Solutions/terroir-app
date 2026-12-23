import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { createGuidedDemoModel } from "@/adapters/agents/demo-model";
import { resolveAgentContext } from "@/adapters/agents/context";
import { createAgentReadToolRegistry } from "@/adapters/agents/tools";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import { readPosWorkspace } from "@/adapters/pilot/pos-read";
import * as receiptReads from "@/adapters/pilot/receiving-history";
import { runTurn, type TurnResult } from "@/domains/agents/conversation";

import { assertCandidateApiUrl } from "../../../scripts/local/candidate-target.mjs";

import type { Driven } from "./load-drive";
import { shortAnswer } from "./load-answers";
import { type Scope, type TenantName, type TenantSize, wineLines } from "./load-plan";
import { hasBehaviour } from "./turn-lanes";

/** The database functions a measured read may call. Each of them only reads. */
export const READ_FUNCTIONS: ReadonlySet<string> = new Set(["pilot_stock_summary", "pilot_stock_live_bottles", "pilot_read_bottle_history", "pilot_agent_catalog_candidates"]);

/** Whether a request can only read from the local API. */
export function isLocalRead(apiUrl: string, url: string, method: string): boolean {
  const target = new URL(url);
  if (target.origin !== new URL(apiUrl).origin) return false;
  if (method === "GET" || method === "HEAD") return true;
  const called = /^\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(target.pathname);
  return method === "POST" && called !== null && READ_FUNCTIONS.has(called[1]);
}

/** A fetch that refuses everything but those reads, so timing the screens can never write. */
export function readOnlyFetch(apiUrl: string, transport: typeof fetch = fetch): typeof fetch {
  assertCandidateApiUrl(apiUrl);
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (!isLocalRead(apiUrl, url, method)) throw new Error(`the load only reads, from the local API; refused ${method} ${new URL(url).pathname}`);
    return transport(input, init);
  };
}

/** A signed-in person's client that can only read. */
export async function readOnlyClient(apiUrl: string, publishableKey: string, session: { access_token: string; refresh_token: string }, transport?: typeof fetch): Promise<SupabaseClient> {
  const client = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: readOnlyFetch(apiUrl, transport) },
  });
  const { error } = await client.auth.setSession(session);
  if (error) throw new Error("a load person's session was not accepted");
  return client;
}

/** The receipt read of this checkout's screen: one page when it pages, the whole history when it does not. */
export function screenReceiptRead(reads: object = receiptReads): { name: string; read: (client: SupabaseClient, scope: { businessId: string; venueId: string }) => Promise<unknown> } {
  const paged = "readReceiptPage" in reads ? reads.readReceiptPage : undefined;
  if (typeof paged !== "function") return { name: "readReceiptHistory", read: (client, scope) => receiptReads.readReceiptHistory(client, scope) };
  const firstPage = { filter: { search: "", from: null, before: null, receiptId: null }, after: null };
  return { name: "readReceiptPage", read: (client, scope) => paged(client, scope, firstPage) as Promise<unknown> };
}

/** What people ask. Every question has an answer in the seeded business, so an empty one is a failure. */
export function questions(tenant: TenantName, hasDeliveries: boolean = hasBehaviour("delivery-lookup")): string[] {
  const { producer, wine } = wineLines(tenant, 1)[0];
  return [`How many bottles of ${producer} ${wine} are left?`, "What’s in stock?", "Which bottles are open?", ...(hasDeliveries ? ["What came in recently?"] : [])];
}

/** Throws unless the turn answered from records it read, with no failed lookup. */
export function answered(result: TurnResult): TurnResult {
  if (result.kind === "failed" || result.kind === "refused") throw new Error(`assistant ${result.kind}: ${result.reason}`);
  if (result.kind !== "answer") throw new Error("assistant prepared a change for a question");
  if (result.refusals.length > 0) throw new Error(`assistant lookup refused: ${result.refusals[0].code}`);
  if (result.readState !== "rows" || ("lookupFaults" in result && Number(result.lookupFaults) > 0)) throw new Error(`assistant read: ${result.readState ?? "unknown"}`);
  return result;
}

const refuseWrite = async (): Promise<never> => { throw new Error("the load never writes a proposal"); };

/** One keyless guided turn, from the signed-in request to the answer. The route's saving of the conversation is left out: this client cannot write. */
async function assistantTurn(client: SupabaseClient, scope: Scope, message: string): Promise<TurnResult> {
  const request = new Request(`http://localhost/api/pilot/agent/turn?businessId=${scope.tenantId}&venueId=${scope.venueId}`);
  const resolved = await resolveAgentContext(request, client, { route: "/pilot/today" });
  if (resolved.kind === "response") throw new Error(`assistant context: ${resolved.response.status}`);
  return answered(await runTurn({
    context: resolved.context, message, history: [], model: createGuidedDemoModel(), tools: createAgentReadToolRegistry(client), writer: { propose: refuseWrite },
  }));
}

/** The four reads of one signed-in person, through the adapters the routes call, and what their answers must hold. */
export function tenantReads(client: SupabaseClient, tenant: TenantName, userId: string, scope: Scope, size: TenantSize): Omit<Driven, "other"> {
  const receipts = screenReceiptRead(), asked = questions(tenant);
  return {
    questions: asked.length, short: shortAnswer(tenant, size),
    reads: {
      stock: () => readPhysicalStock(client, scope),
      sales: () => readPosWorkspace(client, userId, scope),
      receipts: () => receipts.read(client, { businessId: scope.tenantId, venueId: scope.venueId }),
      assistant: (n) => assistantTurn(client, scope, asked[n % asked.length]),
    },
  };
}
