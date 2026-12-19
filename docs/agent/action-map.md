# Pilot action map

Assistant can propose: 2 of 21 write actions.

One row for each write method of each write route file, and one `server action` row for each server action file,
that the checks below find under `src/` outside the exclusions in "Outside the map". Each row is marked
"assistant can propose: yes" or "no". This file is generated from
`src/test/contracts/agent-action-map.data.ts` by `src/test/contracts/agent-action-map.render.ts`,
and the contract test in `src/test/contracts/agent-action-map.test.ts` fails when it differs from the render
or when one of the checks below finds that the data and the source tree disagree. Do not edit it by hand: change the data, then run
`bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u` to update it. CI runs the test on every pull request.

## What counts as a write

This test is a drift guard for ordinarily written source. Coverage reads text markers, so it does not defend against
source written to evade it; the forms that review found it misses are under "Not covered". Code review is the boundary for
those. The assistant's only write path is its runtime transport allowlist: `proposalOnlyFetch` in
`src/adapters/agents/proposal-only-client.ts` refuses every request except a `POST` to the propose function's path on the
configured Supabase origin. Reads go over the person's ordinary client and are not part of this map.

Coverage is decided by file, never by URL. The test walks every file under `src/`, in every folder (route groups,
dynamic and catch-all segments, parallel-route slots and `node_modules` folders included), and skips only test files:
`*.test.*`, `*.spec.*` and files under a `__tests__` folder. A symbolic link under `src/` outside a `__tests__` folder fails the test.

- Route files: a file under `src/app` named `route.ts`, `route.tsx`, `route.js`, `route.jsx` or `route.mjs` is a write file
  when its text matches one of these markers: `POST`, `PUT`, `PATCH` or `DELETE` as a whole upper-case word anywhere
  (a comment counts); `export`, optional white space and `*`; `export`, optional white space, an optional `type`, a
  `{ ... }` list and `from`; a backslash and `u` followed by a hex digit or `{` (`\u`); or `module.exports`, `exports`
  followed by `.` or `[`, or `require(`, with optional white space around the `.` of `module.exports` and before the `.`, the `[` or the `(` of the others.
  A write route file that has any row, and any route file a method row names, needs one row for each write method the
  shared route inventory (`scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) reports for it,
  and no row for another method. A write route file rowed only as a `server action` therefore fails when the inventory
  reports a write method for it.
  A write route file whose markers match but for which the inventory reports no write method (a `GET` route that names
  `POST` in a comment or a `fetch` call) is cleared as follows. A `route.ts` under `src/app/api`, the only files the inventory
  reads, is cleared by a `server action` row when it holds a server action, or by an exclusion that names the file exactly.
  Any other write route file (another name such as `route.tsx` or `route.js`, or a `route.ts` outside `src/app/api`) is cleared
  only by an exclusion that names the file exactly, with a reason; a `server action` row alone leaves it failing.
  An exclusion that names a `route.ts` under `src/app/api` with a reported write method fails. That check runs only for those
  files: an exclusion of another route file is trusted on its reason. An exclusion that names a file never covers another route
  file, a sibling or a child.
  Two `POST` routes (`advice` and `recheck`) are read in effect but are listed, because method alone cannot tell.
- Server actions: a file under `src/`, of any extension, is a server action file when its text holds the words
  use server, with one space between them and a quote character directly on each side: a double quote, a single quote
  or a backtick, and the two need not match. A comment or a string counts, not only a directive.
  Each such file in the map needs a row with method `server action`. A file that is both a write route file and a server
  action file needs both: a row for each write method and a `server action` row.
  No row in the table has method `server action` today.

## The "assistant can propose" column

`yes` means the assistant creates a proposal row through this action, which a person then confirms, rejects or undoes.
The answer is declared in the data, with the proposal kinds the action creates, and reviewed by a person.
A yes row must name at least one kind, a no row none, and every kind in `PROPOSAL_KINDS` (`receive.commit`, `receive.commit_prepared_cost`) must be named by some yes row.

Today 2 routes create a proposal: `agent/proposals` (the direct channel) and `agent/turn` (a conversation turn that ends in at most one proposal).
`agent/turn` is not in the route policy on main (`src/lib/pilot/route-policy.ts`), so it answers 404 until that policy entry lands.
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

Every write file is a row above or sits under exactly one of these 25 exclusions, never both.
An exclusion that ends in `/` is a folder and covers every file under it; any other exclusion names one file and covers only that file.
An exclusion that covers no write file fails the test, and so does a write file in neither place.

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
- Test files, by name only: `*.test.*` and `*.spec.*`, and any file under a `__tests__` folder. Every other file under `src/` is read, `node_modules` folders included, and a symbolic link outside a `__tests__` folder fails the test. A `pages` router folder (`src/pages`, `pages`) or a root `app` folder fails the test.
- A write outside a route file and a server action file, such as one made while a page renders or in the request proxy (`src/proxy.ts`). The rule classifies files by name and text, not by behaviour.
- A route file whose text matches none of the route file markers above, yet still answers a write. A route file that names a write method only in a comment is still classified.
- Files outside `src/`: a module in a root folder or in the root `node_modules` (a server action module or a route handler) that a file in `src/` imports is not read. A Next config file at the root (`next.config.ts`, `.mjs`, `.js`, `.cjs` or `.mts`) whose text contains the word `pageExtensions` fails the test, because that setting would change which names are route files.
- A comment between `export` and the `*` or `{` of a re-export (for example `export /* note */ * from`). The re-export markers do not match it.
- A server action directive spelled with an escape (`"use\x20server"`, or a `\u0073` in place of a letter) or split by a line continuation inside the string. The server action marker does not match it.
- An escape other than `\u` in an export name, such as a `\x` escape in a quoted export name (`export { h as "P\x4fST" }`). The route file markers do not match it.
- A computed `pageExtensions` key in the Next config, such as one built by joining two strings. The config check matches the literal word only.
- Write files under the exclusions in "Outside the map" above. Each is excluded with a reason, and an exclusion that covers no write file fails the test.
- A `pageExtensions` set in a module that the root config imports and spreads. The config check reads the text of the config files only, so it does not see it.
- A CommonJS route file that builds the method name at run time, such as `module["exports"] = { [m]: h }` or `Object.defineProperty(exports, m, ...)`. The text names no method and neither written form holds a route file marker, so the file is not seen unless another marker matches it.
- The method column is checked by the shared route inventory, which reads only files named `route.ts` under `src/app/api`. A rowed route file of another name or place fails the test until that inventory reads it.
- The link from a yes row to its route's real behaviour is declared and reviewed, not computed. The transport-user allowlist guards it on marker text only: a route file that re-exports another route's handler (for example the turn route's `POST` re-exported from a route file with a `no` row) or that builds the function name by concatenation (`'pilot_' + 'agent_propose'`) is not seen unless it names a marker. The markers include the propose-only client's path constant `PROPOSE_RPC_PATH` and its `proposalOnlyFetch`.

## Files that name a proposal transport marker

Every non-test file under `src/` whose text holds a proposal transport marker, as a literal name, must be listed here,
and every listed file must still hold one. A new file that names a marker fails the test until a person lists it with a
reason. A path to a proposal that names no marker is not seen (see "Not covered").

- `src/adapters/agents/proposal-only-client.ts`: Builds the propose-only writer that can reach the propose function and nothing else.
- `src/adapters/agents/proposal-rpc.ts`: Defines the writer and the rpc calls for propose, list, confirm, reject, undo and cost read.
- `src/app/api/pilot/agent/proposals/route.ts`: Row `Create a proposal`: a person or role posts a receiving proposal.
- `src/app/api/pilot/agent/turn/route.ts`: Row `Run an assistant turn`: a conversation turn that ends in at most one proposal.
- `src/domains/agents/conversation/propose-step.ts`: Comment only; names the capabilities the propose function checks. Reached from the turn route.
- `src/domains/agents/ports.ts`: Comment only; says the transport reaches the propose function and nothing else.
- `src/test/contracts/agent-action-map.data.ts`: Row `Run an assistant turn` names the propose-only writer by function, a not-covered line names the client's markers, and the scope paragraph names `proposalOnlyFetch`.
- `src/test/contracts/agent-action-map.helpers.ts`: This check's own marker list.
- `src/types/database.ts`: Generated database types name every function, including the propose function.
