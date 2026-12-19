# Pilot action map

Assistant can propose: 2 of 21 write actions.

Every write the pilot pages and the pilot API routes make, one row each, marked
"assistant can propose: yes" or "no". This file is generated from
`src/test/contracts/agent-action-map.data.ts` by `src/test/contracts/agent-action-map.render.ts`,
and the contract test in `src/test/contracts/agent-action-map.test.ts` fails when it differs from the render
or when the data and the source tree disagree. Do not edit it by hand: change the data, then run
`bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u` to update it. CI runs the test on every pull request.

## What counts as a write

Coverage is decided by file, never by URL. The test walks every file under `src/`, in every folder (route groups,
dynamic and catch-all segments, parallel-route slots and `node_modules` folders included), and skips only test files:
`*.test.*`, `*.spec.*` and files under a `__tests__` folder. A symbolic link under `src/` fails the test.

- Route files: a file under `src/app` named `route.ts`, `route.tsx`, `route.js`, `route.jsx` or `route.mjs` is a write file
  when its text names `POST`, `PUT`, `PATCH` or `DELETE` as a word (a comment counts), holds an `export *` or an
  `export { ... } from` re-export, an identifier escape (`\u`), or a CommonJS `module.exports`, `exports.` or `require(`.
  A rowed route file's methods must equal the write methods the shared route inventory
  (`scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) reports for it.
  Two `POST` routes (`advice` and `recheck`) are read in effect but are listed, because method alone cannot tell.
- Server actions: any file under `src/`, of any extension, whose text holds the `"use server"` directive in any quote style
  (double, single or backtick).
  Each such file in the map has one row with method `server action`.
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

## Outside the map

Every write file is a row above or sits under exactly one of these 25 folders, never both.
A folder that holds no write file fails the test, and so does a write file in neither place.

- `src/app/api/bins/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/brand-kit/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/cellar/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/cellar-health/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/import/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/inventory/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/open-bottles/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/pdf/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/pour/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/pricing-recommendations/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/reconcile/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/reconcile-queue/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/restaurant/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/scan/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/scan-bottle/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/scans/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/stock-adjustments/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/team/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/wine-list-items/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/wine-list-sections/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/wine-lists/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/wines/`: Legacy app surface: `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/api/dev-login/`: Development sign-in bypass: it answers 404 in production, `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/auth/`: Account state (sign-out route, password reset server action), not a pilot write. `src/proxy.ts` answers 404 for these paths, and the assistant has no transport to them.
- `src/app/login/`: Sign-in server actions. `src/proxy.ts` answers 404 to a server action post to `/login`; pilot sign-in is the `Sign in` row. The assistant has no transport to them.

## Not covered

- Client-only state (nothing leaves the browser).
- Test files, by name only: `*.test.*` and `*.spec.*`, and any file under a `__tests__` folder. Every other file under `src/` is read, `node_modules` folders included, and a symbolic link fails the test. A `pages` router folder (`src/pages`, `pages`) or a root `app` folder fails the test.
- A write outside a route file and a server action file, such as one made while a page renders or in the request proxy (`src/proxy.ts`). The rule classifies files by name and text, not by behaviour.
- A route file that names no write method as a word and holds no re-export, identifier escape, `module.exports`, `exports.` or `require(`, yet still answers a write. A route file that names a write method only in a comment is still classified.
- Files outside `src/`: a module in a root folder or in the root `node_modules` (a `"use server"` module or a route handler) that a file in `src/` imports is not read. A `pageExtensions` setting in `next.config` fails the test, because it would change which names are route files.
- Write files under the folders in "Outside the map" above. They are excluded by folder with a reason, and a folder that holds no write file fails the test.
- The method column is checked by the shared route inventory, which reads only files named `route.ts` under `src/app/api`. A rowed route file of another name or place fails the test until that inventory reads it.
- The link from a yes row to its route's real behaviour is declared and reviewed, not computed. The transport-user allowlist guards it on marker text only: a route file that re-exports another route's handler (for example the turn route's `POST` re-exported from a route file with a `no` row) or that builds the function name by concatenation (`'pilot_' + 'agent_propose'`) is not seen unless it names a marker. The markers include the propose-only client's path constant `PROPOSE_RPC_PATH` and its `proposalOnlyFetch`.

## Files that name a proposal transport marker

Every non-test file under `src/` whose text holds a proposal transport marker must be listed here, and every listed file
must still hold one. A new path to a proposal fails the test until a person decides its row.

- `src/adapters/agents/proposal-only-client.ts`: Builds the propose-only writer that can reach the propose function and nothing else.
- `src/adapters/agents/proposal-rpc.ts`: Defines the writer and the rpc calls for propose, list, confirm, reject, undo and cost read.
- `src/app/api/pilot/agent/proposals/route.ts`: Row `Create a proposal`: a person or role posts a receiving proposal.
- `src/app/api/pilot/agent/turn/route.ts`: Row `Run an assistant turn`: a conversation turn that ends in at most one proposal.
- `src/domains/agents/conversation/propose-step.ts`: Comment only; names the capabilities the propose function checks. Reached from the turn route.
- `src/domains/agents/ports.ts`: Comment only; says the transport reaches the propose function and nothing else.
- `src/test/contracts/agent-action-map.data.ts`: Row `Run an assistant turn` names the propose-only writer by function, and a not-covered line names the client's markers.
- `src/test/contracts/agent-action-map.helpers.ts`: This check's own marker list.
- `src/types/database.ts`: Generated database types name every function, including the propose function.
