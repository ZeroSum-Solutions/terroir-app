# Pilot action map

Assistant can propose: 2 of 21 write actions.

Every write the pilot pages and the pilot API routes make, one row each, marked
"assistant can propose: yes" or "no". `src/test/contracts/agent-action-map.test.ts` reads this file
and fails when the table and the source tree disagree. CI runs it on every pull request
(the "Workflow safety and archived contracts" step runs `src/test/contracts`).

## What counts as a write

- Routes: every `POST`, `PUT`, `PATCH` or `DELETE` that `src/app/api/pilot/**/route.ts` exports,
  as the repo's own route inventory (`scripts/generate-api-route-inventory.mjs`, the extractor
  `pnpm verify:api-contract` gates) reports them. `GET`-only routes are reads and are not listed.
  Two `POST` routes (advice and recheck) are read in effect but are listed, because method alone
  cannot tell.
- Server actions: any file under `src/app/pilot/**`, of any extension, whose text holds a
  `"use server"` directive anywhere. Each such file needs exactly one row with Method `server action`
  and the file path in the Handler file column; its Note lists the actions it holds in words.
  The test reads text, not syntax, so default, destructured, inline, anonymous and object-method
  actions are all covered. Test files (`*.test.*`, `*.spec.*`) and `__tests__` folders are skipped.
  None exist on main today, so the table has no such row.

The Method column holds the HTTP method (`POST`, `PUT`, `PATCH`, `DELETE`) for a route row, or
`server action` for a server-action file row.

## Not covered

- Client-only state (nothing leaves the browser).
- Routes outside `src/app/api/pilot/**`, and server actions outside `src/app/pilot/**` (the
  login actions in `src/app/login/actions.ts` change sign-in state and are not pilot pages).
- Route files the shared inventory does not read. The extractor reads only files named
  `route.ts`, so a `route.tsx`, `route.js` or `route.mjs` is not seen. `pnpm verify:api-contract`
  has the same limit, and this test does not add a second extractor.
- Route handlers under `src/app/pilot/**`, which the inventory does not read.
- `"use server"` modules outside `src/app/pilot/**` that a pilot page imports.
- A proposal made through a transport this test does not know by name. The test knows
  `createProposalOnlyWriter`, `createProposalWriter` and `pilot_agent_propose`, and follows an
  import up to four modules deep.

## The "assistant can propose" column

`yes` means the assistant creates a proposal row through this action, which a person then
confirms, rejects or undoes. It is tied to code, not to prose:

- A yes row must be a route under `src/app/api/pilot/agent/` whose own handler (decided per
  method, not per file) reaches a proposal transport, and every such handler must be marked yes.
  The test computes the set from the source with the TypeScript parser and compares it with the
  yes rows. A re-exported handler cannot be read, so the test counts it as proposing when its file
  holds a transport.
- A yes row's Note must name the proposal kind it creates, taken from `PROPOSAL_KINDS` in
  `src/domains/agents/proposal.ts` (`receive.commit`, `receive.commit_prepared_cost`), as a whole
  token, and every kind must be named by some yes row. The route source does not name its kind,
  so which kind a route creates is kept by this note and by review, not by the test.
- The header count "X of N" must equal the yes rows and the total rows.

Today two routes create a proposal: `agent/proposals` (POST, the direct channel) and
`agent/turn` (POST, a conversation turn that ends in at most one proposal). The receiving route
is a person's direct commit, so it is `no`. `confirm`, `reject` and `undo` are person actions
on a proposal and are `no`.

## Write actions

| Action | Handler file | Method | Changes | Calls | Triggered from | Assistant can propose | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Receive a delivery | `src/app/api/pilot/receiving/route.ts` | POST | stock, money | `receive`, `createStockLedgerAdapter` (`pilot_commit_receipt`); `commitPreparedCost` (`pilot_commit_prepared_receiving_cost`) | `/pilot/receiving` | no | A person's direct commit. The assistant proposes the same two kinds through `agent/proposals`. |
| Correct or replace a receipt | `src/app/api/pilot/receiving/correction/route.ts` | POST | stock | `correct`, `replaceReceipt` | `/pilot/receiving` | no | |
| Save a private cost draft | `src/app/api/pilot/receiving/cost-draft/route.ts` | POST | money | `writeCostRecord` (`pilot_write_receiving_cost_draft`) | `/pilot/receiving` | no | |
| Begin or commit a count | `src/app/api/pilot/count/route.ts` | POST | stock | `physicalPost`, `commitPhysicalRequest` | `/pilot/count`, `/pilot/service` | no | |
| Record service or materialize | `src/app/api/pilot/service/route.ts` | POST | stock | `physicalPost`, `commitPhysicalRequest` | `/pilot/service` | no | |
| Create or move a place | `src/app/api/pilot/places/route.ts` | POST | catalog, stock | `commitVenuePlace` (`pilot_commit_venue_place`) | `/pilot/service` | no | |
| Add, move or identify a bottle | `src/app/api/pilot/collection/route.ts` | POST | catalog, stock | `commitCollection` (`pilot_commit_collection`) | `/pilot/collection` | no | |
| Save a bottle photo | `src/app/api/pilot/collection/photo/route.ts` | POST | catalog | `prepareCollectionPhoto`, `commitCollection` | `/pilot/collection` | no | |
| Post POS depletion | `src/app/api/pilot/pos/route.ts` | POST | stock | `commitPos` (`pilot_commit_pos`) | `/pilot/count` | no | |
| Import POS sales | `src/app/api/pilot/pos/import/route.ts` | POST | stock, catalog | `commitPosImport`, `commitPosImportV2` (`pilot_commit_pos_import`) | `/pilot/count` | no | |
| Map a POS item to a wine | `src/app/api/pilot/pos/mappings/route.ts` | POST | catalog | `commitPosMapping` (`pilot_commit_pos_mapping`) | `/pilot/count` | no | |
| Assert wine facts | `src/app/api/pilot/discovery/facts/route.ts` | POST | catalog | `commitWineAssertion` (`pilot_assert_wine_facts`) | `/pilot/discovery` | no | |
| Ask for stock advice | `src/app/api/pilot/discovery/advice/route.ts` | POST | other | `evaluateStockAdvice` | `/pilot/discovery` | no | Read in effect; no database write seen. |
| Recheck advice candidates | `src/app/api/pilot/discovery/recheck/route.ts` | POST | other | `readAdviceCandidates` | `/pilot/discovery` | no | Read in effect; no database write seen. |
| Sign in | `src/app/api/pilot/session/route.ts` | POST | permissions | Supabase `createClient` | `/login` (`src/app/login/password-form.tsx`), `/pilot` | no | Sets the session cookie. |
| Sign out | `src/app/api/pilot/session/route.ts` | DELETE | permissions | Supabase `createClient` | `/pilot` | no | Clears the session cookie. |
| Run an assistant turn | `src/app/api/pilot/agent/turn/route.ts` | POST | other | `createProposalOnlyWriter` | none on main | yes | Creates at most one proposal row, of kind `receive.commit` or `receive.commit_prepared_cost`, through the propose-only writer. No stock change. |
| Create a proposal | `src/app/api/pilot/agent/proposals/route.ts` | POST | other | `proposeReceiving`, `createProposalDesk` | none on main | yes | Creates one proposal row, of kind `receive.commit` or `receive.commit_prepared_cost`, through the propose-only writer. No stock change. |
| Confirm a proposal | `src/app/api/pilot/agent/proposals/confirm/route.ts` | POST | stock, money | `createProposalDesk` | `/pilot/today` | no | Person action; executes a receiving proposal. |
| Reject a proposal | `src/app/api/pilot/agent/proposals/reject/route.ts` | POST | other | `createProposalDesk` | `/pilot/today` | no | Person action; sets proposal state. |
| Undo a proposal | `src/app/api/pilot/agent/proposals/undo/route.ts` | POST | stock | `createProposalDesk` | `/pilot/today` | no | Person action; undoes an executed receiving proposal. |
