# Pilot action map

Assistant can propose: 1 of 21 write handlers.

This table lists every write the pilot makes through `src/app/api/pilot/**` and every
`"use server"` module under `src/app/pilot/**`. The test in `src/test/agent-action-map/`
reads this file and fails when the table and the source tree disagree.

## What counts as a write

A write handler is a `route.ts` under `src/app/api/pilot/**` that exports `POST`, `PUT`,
`PATCH` or `DELETE`, or a module under `src/app/pilot/**` that starts with `"use server"`
(one row per exported server action, default export included, and one per function
that carries its own `"use server"` directive). One row per route file and HTTP method. In the Method column a route row holds the HTTP
method and a server-action row holds `action:<export name>` (`action:default` for a default
export); the test matches rows to handlers on that value. `GET`-only
routes are reads and are not listed. A route that is only a read in effect but is reached
by `POST` (the advice and recheck routes) is listed, because the test cannot tell reads
from writes by method alone.

Not covered: client-only state, routes outside `src/app/api/pilot/**` and server actions
outside `src/app/pilot/**` (the login actions in `src/app/login/actions.ts` change
sign-in state and are not pilot pages).

## The "assistant can propose" column

`yes` means the assistant can propose this action as a proposal row that a person then
confirms. `no` means it cannot. Today only receiving a delivery can be proposed, as the
proposal kinds `receive.commit` and `receive.commit_prepared_cost`.

The agent routes need a note:

- `agent/turn` and `agent/proposals` (POST) are the channel the assistant uses to propose.
  They write the proposal row, not stock, so they are `no`.
- `confirm`, `reject` and `undo` are person actions on a proposal. The assistant cannot
  propose them, so they are `no`.

## Table

| Action | Handler file | Method | Changes | Calls | Triggered from | Assistant can propose | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Receive a delivery | `src/app/api/pilot/receiving/route.ts` | POST | stock, money | `receive`, `createStockLedgerAdapter` (`pilot_commit_receipt`); `commitPreparedCost` (`pilot_commit_prepared_receiving_cost`) | `/pilot/receiving` | yes | Proposal kinds `receive.commit` and `receive.commit_prepared_cost`; a person confirms. |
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
| Sign in | `src/app/api/pilot/session/route.ts` | POST | permissions | Supabase `createClient` | `/pilot`, `/login` | no | Sets the session cookie. |
| Sign out | `src/app/api/pilot/session/route.ts` | DELETE | permissions | Supabase `createClient` | `/pilot` | no | Clears the session cookie. |
| Run an assistant turn | `src/app/api/pilot/agent/turn/route.ts` | POST | other | `createProposalOnlyWriter` | none (called by the assistant client in `src/adapters/pilot/agent/`) | no | The assistant's channel; ends in at most one receiving proposal row. No stock change. |
| Create a proposal | `src/app/api/pilot/agent/proposals/route.ts` | POST | other | `proposeReceiving`, `createProposalDesk` | none (called by the assistant client in `src/adapters/pilot/agent/`) | no | The assistant's channel; writes the proposal row only. |
| Confirm a proposal | `src/app/api/pilot/agent/proposals/confirm/route.ts` | POST | stock, money | `createProposalDesk` | `/pilot/today` | no | Person action; executes a receiving proposal. |
| Reject a proposal | `src/app/api/pilot/agent/proposals/reject/route.ts` | POST | other | `createProposalDesk` | `/pilot/today` | no | Person action; sets proposal state. |
| Undo a proposal | `src/app/api/pilot/agent/proposals/undo/route.ts` | POST | stock | `createProposalDesk` | `/pilot/today` | no | Person action; undoes an executed receiving proposal. |
