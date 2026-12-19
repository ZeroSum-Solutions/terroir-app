# Pilot action map

Assistant can propose: 2 of 21 write actions.

Every write the pilot pages and the pilot API routes make, one row each, marked
"assistant can propose: yes" or "no". This file is generated from
`src/test/contracts/agent-action-map.data.ts` by `src/test/contracts/agent-action-map.render.ts`,
and the contract test in `src/test/contracts/agent-action-map.test.ts` fails when it differs from the render
or when the data and the source tree disagree. Do not edit it by hand: change the data, then run
`bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u` to update it. CI runs the test on every pull request.

## What counts as a write

- Routes: every `POST`, `PUT`, `PATCH` or `DELETE` that the repo's own route inventory
  (`scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) reports for a URL at or under
  `/api/pilot` (including a dynamic segment right after `/api`, which could serve it), or for a file under `src/app/api/pilot/`.
  The inventory is run on `src/app/api` and on each `api` folder under route groups, such as `src/app/(group)/api`. `GET`-only routes are reads and are not listed.
  Two `POST` routes (advice and recheck) are read in effect but are listed, because method alone cannot tell.
- Server actions: any file under `src/app/pilot/**`, of any extension, whose text holds a `"use server"`
  directive anywhere. Each such file has one row with method `server action`. Test files (`*.test.*`, `*.spec.*`)
  and `__tests__` folders are skipped, and a symbolic link under `src/app/pilot` fails the test.
  None exist on main today, so the table has no such row.

## The "assistant can propose" column

`yes` means the assistant creates a proposal row through this action, which a person then confirms, rejects or undoes.
The answer is declared in the data, with the proposal kinds the action creates, and reviewed by a person.
A yes row must name at least one kind, a no row none, and every kind in `PROPOSAL_KINDS` (`receive.commit`, `receive.commit_prepared_cost`) must be named by some yes row.

Today 2 routes create a proposal: `agent/proposals` (the direct channel) and `agent/turn` (a conversation turn that ends in at most one proposal).
The receiving route is a person's direct commit, so it is `no`. `confirm`, `reject` and `undo` are person actions on a proposal and are `no`.

## Write actions

| Action | Handler file | Method | Changes | Calls | Triggered from | Assistant can propose | Kinds | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Receive a delivery | `src/app/api/pilot/receiving/route.ts` | POST | stock, money | `receive`, `createStockLedgerAdapter` (`pilot_commit_receipt`); `commitPreparedCost` (`pilot_commit_prepared_receiving_cost`) | `/pilot/receiving` | no |  | A person's direct commit. The assistant proposes the same two kinds through `agent/proposals`. |
| Correct or replace a receipt | `src/app/api/pilot/receiving/correction/route.ts` | POST | stock | `correct`, `replaceReceipt` | `/pilot/receiving` | no |  |  |
| Save a private cost draft | `src/app/api/pilot/receiving/cost-draft/route.ts` | POST | money | `writeCostRecord` (`pilot_write_receiving_cost_draft`) | `/pilot/receiving` | no |  |  |
| Begin or commit a count | `src/app/api/pilot/count/route.ts` | POST | stock | `physicalPost`, `commitPhysicalRequest` | `/pilot/count`, `/pilot/service` | no |  |  |
| Record service or materialize | `src/app/api/pilot/service/route.ts` | POST | stock | `physicalPost`, `commitPhysicalRequest` | `/pilot/service` | no |  |  |
| Create or move a place | `src/app/api/pilot/places/route.ts` | POST | catalog, stock | `commitVenuePlace` (`pilot_commit_venue_place`) | `/pilot/service` | no |  |  |
| Add, move or identify a bottle | `src/app/api/pilot/collection/route.ts` | POST | catalog, stock | `commitCollection` (`pilot_commit_collection`) | `/pilot/collection` | no |  |  |
| Save a bottle photo | `src/app/api/pilot/collection/photo/route.ts` | POST | catalog | `prepareCollectionPhoto`, `commitCollection` | `/pilot/collection` | no |  |  |
| Post POS depletion | `src/app/api/pilot/pos/route.ts` | POST | stock | `commitPos` (`pilot_commit_pos`) | `/pilot/count` | no |  |  |
| Import POS sales | `src/app/api/pilot/pos/import/route.ts` | POST | stock, catalog | `commitPosImport`, `commitPosImportV2` (`pilot_commit_pos_import`) | `/pilot/count` | no |  |  |
| Map a POS item to a wine | `src/app/api/pilot/pos/mappings/route.ts` | POST | catalog | `commitPosMapping` (`pilot_commit_pos_mapping`) | `/pilot/count` | no |  |  |
| Assert wine facts | `src/app/api/pilot/discovery/facts/route.ts` | POST | catalog | `commitWineAssertion` (`pilot_assert_wine_facts`) | `/pilot/discovery` | no |  |  |
| Ask for stock advice | `src/app/api/pilot/discovery/advice/route.ts` | POST | other | `evaluateStockAdvice` | `/pilot/discovery` | no |  | Read in effect; no database write seen. |
| Recheck advice candidates | `src/app/api/pilot/discovery/recheck/route.ts` | POST | other | `readAdviceCandidates` | `/pilot/discovery` | no |  | Read in effect; no database write seen. |
| Sign in | `src/app/api/pilot/session/route.ts` | POST | permissions | Supabase `createClient` | `/login` (`src/app/login/password-form.tsx`), `/pilot` | no |  | Sets the session cookie. |
| Sign out | `src/app/api/pilot/session/route.ts` | DELETE | permissions | Supabase `createClient` | `/pilot` | no |  | Clears the session cookie. |
| Run an assistant turn | `src/app/api/pilot/agent/turn/route.ts` | POST | other | `createProposalOnlyWriter` | none on main | yes | `receive.commit`, `receive.commit_prepared_cost` | Creates at most one proposal row through the propose-only writer. No stock change. |
| Create a proposal | `src/app/api/pilot/agent/proposals/route.ts` | POST | other | `proposeReceiving`, `createProposalDesk` | none on main | yes | `receive.commit`, `receive.commit_prepared_cost` | Creates one proposal row through the propose-only writer. No stock change. |
| Confirm a proposal | `src/app/api/pilot/agent/proposals/confirm/route.ts` | POST | stock, money | `createProposalDesk` | `/pilot/today` | no |  | Person action; executes a receiving proposal. |
| Reject a proposal | `src/app/api/pilot/agent/proposals/reject/route.ts` | POST | other | `createProposalDesk` | `/pilot/today` | no |  | Person action; sets proposal state. |
| Undo a proposal | `src/app/api/pilot/agent/proposals/undo/route.ts` | POST | stock | `createProposalDesk` | `/pilot/today` | no |  | Person action; undoes an executed receiving proposal. |

## Not covered

- Client-only state (nothing leaves the browser).
- Routes outside `src/app/api/pilot/**` whose URL is not under `/api/pilot`, and server actions outside `src/app/pilot/**` (the login actions in `src/app/login/actions.ts` change sign-in state and are not pilot pages).
- Route files the shared inventory does not read. It reads only files named `route.ts`, so a `route.tsx`, `route.js` or `route.mjs` is not seen. `pnpm verify:api-contract` has the same limit, and this test does not add a second extractor. It also reads one source root at a time: this test runs it on `src/app/api` and on each `api` folder reached through route groups only. An `api` folder anywhere else under `src/app` (outside a route group) is not read.
- Route handlers under `src/app/pilot/**`, which the inventory does not read.
- `"use server"` modules outside `src/app/pilot/**` that a pilot page imports.
- The link from a yes row to its route's real behaviour is declared and reviewed, not computed. The transport-user allowlist guards it: a file whose text names a proposal transport marker and is not listed fails the test until a person decides its row. The check is on marker text: a route that reaches a transport only through an import or a re-export is not seen unless it names a marker.

## Files that name a proposal transport marker

Every non-test file under `src/` whose text holds a proposal transport marker must be listed here, and every listed file
must still hold one. A new path to a proposal fails the test until a person decides its row.

- `src/adapters/agents/proposal-only-client.ts`: Builds the propose-only writer that can reach the propose function and nothing else.
- `src/adapters/agents/proposal-rpc.ts`: Defines the writer and the rpc calls for propose, list, confirm, reject, undo and cost read.
- `src/app/api/pilot/agent/proposals/route.ts`: Row `Create a proposal`: a person or role posts a receiving proposal.
- `src/app/api/pilot/agent/turn/route.ts`: Row `Run an assistant turn`: a conversation turn that ends in at most one proposal.
- `src/domains/agents/conversation/propose-step.ts`: Comment only; names the capabilities the propose function checks. Reached from the turn route.
- `src/domains/agents/ports.ts`: Comment only; says the transport reaches the propose function and nothing else.
- `src/test/contracts/agent-action-map.data.ts`: Row `Run an assistant turn` names the propose-only writer by function.
- `src/test/contracts/agent-action-map.helpers.ts`: This check's own marker list.
- `src/types/database.ts`: Generated database types name every function, including the propose function.
