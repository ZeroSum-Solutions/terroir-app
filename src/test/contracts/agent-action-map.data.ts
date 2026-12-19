import type { ProposalKind } from "@/domains/agents/proposal";

/** The source of truth for docs/agent/action-map.md. The document is rendered from this file. */

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE" | "server action";
export type Change = "stock" | "money" | "permissions" | "catalog" | "other";

export type ActionRow = Readonly<{
  action: string;
  handler: string;
  method: WriteMethod;
  changes: readonly Change[];
  domainFunction: string;
  pages: string;
  assistantCanPropose: boolean;
  /** Typed from PROPOSAL_KINDS. Empty exactly when assistantCanPropose is false. */
  kinds: readonly ProposalKind[];
  note: string;
}>;

export type TransportUser = Readonly<{ file: string; reason: string }>;

const ASSISTANT_BOTH: readonly ProposalKind[] = ["receive.commit", "receive.commit_prepared_cost"];

export const actionRows: readonly ActionRow[] = [
  { action: "Receive a delivery", handler: "src/app/api/pilot/receiving/route.ts", method: "POST", changes: ["stock", "money"],
    domainFunction: "`receive`, `createStockLedgerAdapter` (`pilot_commit_receipt`); `commitPreparedCost` (`pilot_commit_prepared_receiving_cost`)",
    pages: "`/pilot/receiving`", assistantCanPropose: false, kinds: [],
    note: "A person's direct commit. The assistant proposes the same two kinds through `agent/proposals`." },
  { action: "Correct or replace a receipt", handler: "src/app/api/pilot/receiving/correction/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`correct`, `replaceReceipt`", pages: "`/pilot/receiving`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Save a private cost draft", handler: "src/app/api/pilot/receiving/cost-draft/route.ts", method: "POST", changes: ["money"],
    domainFunction: "`writeCostRecord` (`pilot_write_receiving_cost_draft`)", pages: "`/pilot/receiving`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Begin or commit a count", handler: "src/app/api/pilot/count/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`physicalPost`, `commitPhysicalRequest`", pages: "`/pilot/count`, `/pilot/service`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Record service or materialize", handler: "src/app/api/pilot/service/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`physicalPost`, `commitPhysicalRequest`", pages: "`/pilot/service`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Create or move a place", handler: "src/app/api/pilot/places/route.ts", method: "POST", changes: ["catalog", "stock"],
    domainFunction: "`commitVenuePlace` (`pilot_commit_venue_place`)", pages: "`/pilot/service`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Add, move or identify a bottle", handler: "src/app/api/pilot/collection/route.ts", method: "POST", changes: ["catalog", "stock"],
    domainFunction: "`commitCollection` (`pilot_commit_collection`)", pages: "`/pilot/collection`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Save a bottle photo", handler: "src/app/api/pilot/collection/photo/route.ts", method: "POST", changes: ["catalog"],
    domainFunction: "`prepareCollectionPhoto`, `commitCollection`", pages: "`/pilot/collection`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Post POS depletion", handler: "src/app/api/pilot/pos/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`commitPos` (`pilot_commit_pos`)", pages: "`/pilot/count`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Import POS sales", handler: "src/app/api/pilot/pos/import/route.ts", method: "POST", changes: ["stock", "catalog"],
    domainFunction: "`commitPosImport`, `commitPosImportV2` (`pilot_commit_pos_import`)", pages: "`/pilot/count`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Map a POS item to a wine", handler: "src/app/api/pilot/pos/mappings/route.ts", method: "POST", changes: ["catalog"],
    domainFunction: "`commitPosMapping` (`pilot_commit_pos_mapping`)", pages: "`/pilot/count`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Assert wine facts", handler: "src/app/api/pilot/discovery/facts/route.ts", method: "POST", changes: ["catalog"],
    domainFunction: "`commitWineAssertion` (`pilot_assert_wine_facts`)", pages: "`/pilot/discovery`", assistantCanPropose: false, kinds: [], note: "" },
  { action: "Ask for stock advice", handler: "src/app/api/pilot/discovery/advice/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`evaluateStockAdvice`", pages: "`/pilot/discovery`", assistantCanPropose: false, kinds: [], note: "Read in effect; no database write seen." },
  { action: "Recheck advice candidates", handler: "src/app/api/pilot/discovery/recheck/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`readAdviceCandidates`", pages: "`/pilot/discovery`", assistantCanPropose: false, kinds: [], note: "Read in effect; no database write seen." },
  { action: "Sign in", handler: "src/app/api/pilot/session/route.ts", method: "POST", changes: ["permissions"],
    domainFunction: "Supabase `createClient`", pages: "`/login` (`src/app/login/password-form.tsx`), `/pilot`", assistantCanPropose: false, kinds: [], note: "Sets the session cookie." },
  { action: "Sign out", handler: "src/app/api/pilot/session/route.ts", method: "DELETE", changes: ["permissions"],
    domainFunction: "Supabase `createClient`", pages: "`/pilot`", assistantCanPropose: false, kinds: [], note: "Clears the session cookie." },
  { action: "Run an assistant turn", handler: "src/app/api/pilot/agent/turn/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createProposalOnlyWriter`", pages: "none on main", assistantCanPropose: true, kinds: ASSISTANT_BOTH,
    note: "Creates at most one proposal row through the propose-only writer. No stock change." },
  { action: "Create a proposal", handler: "src/app/api/pilot/agent/proposals/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`proposeReceiving`, `createProposalDesk`", pages: "none on main", assistantCanPropose: true, kinds: ASSISTANT_BOTH,
    note: "Creates one proposal row through the propose-only writer. No stock change." },
  { action: "Confirm a proposal", handler: "src/app/api/pilot/agent/proposals/confirm/route.ts", method: "POST", changes: ["stock", "money"],
    domainFunction: "`createProposalDesk`", pages: "`/pilot/today`", assistantCanPropose: false, kinds: [], note: "Person action; executes a receiving proposal." },
  { action: "Reject a proposal", handler: "src/app/api/pilot/agent/proposals/reject/route.ts", method: "POST", changes: ["other"],
    domainFunction: "`createProposalDesk`", pages: "`/pilot/today`", assistantCanPropose: false, kinds: [], note: "Person action; sets proposal state." },
  { action: "Undo a proposal", handler: "src/app/api/pilot/agent/proposals/undo/route.ts", method: "POST", changes: ["stock"],
    domainFunction: "`createProposalDesk`", pages: "`/pilot/today`", assistantCanPropose: false, kinds: [], note: "Person action; undoes an executed receiving proposal." },
];

export const notCovered: readonly string[] = [
  "Client-only state (nothing leaves the browser).",
  "Routes outside `src/app/api/pilot/**` whose URL is not under `/api/pilot`, and server actions outside `src/app/pilot/**` (the login actions in `src/app/login/actions.ts` change sign-in state and are not pilot pages).",
  "Route files the shared inventory does not read. It reads only files named `route.ts`, so a `route.tsx`, `route.js` or `route.mjs` is not seen. `pnpm verify:api-contract` has the same limit, and this test does not add a second extractor. It also reads one source root at a time: this test runs it on `src/app/api` and on each `api` folder reached through route groups only. An `api` folder anywhere else under `src/app` (outside a route group) is not read.",
  "Route handlers under `src/app/pilot/**`, which the inventory does not read.",
  "`\"use server\"` modules outside `src/app/pilot/**` that a pilot page imports.",
  "The link from a yes row to its route's real behaviour is declared and reviewed, not computed. The transport-user allowlist guards it: a file whose text names a proposal transport marker and is not listed fails the test until a person decides its row. The check is on marker text: a route that reaches a transport only through an import or a re-export is not seen unless it names a marker.",
];

/** Every non-test file under src/ whose text holds a proposal transport marker. Fails closed in both directions. */
export const proposalTransportUsers: readonly TransportUser[] = [
  { file: "src/adapters/agents/proposal-only-client.ts", reason: "Builds the propose-only writer that can reach the propose function and nothing else." },
  { file: "src/adapters/agents/proposal-rpc.ts", reason: "Defines the writer and the rpc calls for propose, list, confirm, reject, undo and cost read." },
  { file: "src/app/api/pilot/agent/proposals/route.ts", reason: "Row `Create a proposal`: a person or role posts a receiving proposal." },
  { file: "src/app/api/pilot/agent/turn/route.ts", reason: "Row `Run an assistant turn`: a conversation turn that ends in at most one proposal." },
  { file: "src/domains/agents/conversation/propose-step.ts", reason: "Comment only; names the capabilities the propose function checks. Reached from the turn route." },
  { file: "src/domains/agents/ports.ts", reason: "Comment only; says the transport reaches the propose function and nothing else." },
  { file: "src/test/contracts/agent-action-map.data.ts", reason: "Row `Run an assistant turn` names the propose-only writer by function." },
  { file: "src/test/contracts/agent-action-map.helpers.ts", reason: "This check's own marker list." },
  { file: "src/types/database.ts", reason: "Generated database types name every function, including the propose function." },
];
