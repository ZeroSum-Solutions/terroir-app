# Pilot action map

Assistant can propose: 2 of the write actions below.

Each row of the table below is marked "assistant can propose: yes" or "no". This file is generated from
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
  A `POST` that is a read in effect is listed too, because method alone cannot tell. Its note says so.
- Server actions: a file under `src/`, of any extension, is a server action file when its text holds the words
  use server, with one space between them and a quote character directly on each side: a double quote, a single quote
  or a backtick, and the two need not match. A comment or a string counts, not only a directive.
  No row in the table has method `server action` today.

The Clearing cases table says which files a row or an exclusion clears.

## The "assistant can propose" column

`yes` means the assistant creates a proposal row through this action, which a person then confirms, rejects or undoes.
The answer is declared in the data, with the proposal kinds the action creates, and reviewed by a person.
A yes row must name at least one kind, a no row none, and every kind in `PROPOSAL_KINDS` (`receive.commit`, `receive.commit_prepared_cost`) must be named by some yes row.

Today 2 routes create a proposal: `agent/proposals` (the direct channel) and `agent/turn` (a conversation turn that ends in at most one proposal).
`agent/turn` is in the route policy (`src/lib/pilot/route-policy.ts`), so people reach it from Ask Terroir.
The receiving route is a person's direct commit, so it is `no`. `confirm`, `reject` and `undo` are person actions on a proposal and are `no`.

## Write actions

| Action | Handler file | Method | Changes | Calls | Triggered from | Assistant can propose | Kinds | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Receive a delivery | `src/app/api/pilot/receiving/route.ts` | POST | stock, money | `receive`, `createStockLedgerAdapter` (`pilot_commit_receipt`); `commitPreparedCost` (`pilot_commit_prepared_receiving_cost`) | `/pilot/receiving` | no |  | A person's direct commit. The assistant proposes the same two kinds through `agent/proposals`. |
| Correct or replace a receipt | `src/app/api/pilot/receiving/correction/route.ts` | POST | stock | `correct`, `replaceReceipt` | `/pilot/receiving` | no |  |  |
| Suggest wines for a delivery list | `src/app/api/pilot/receiving/match/route.ts` | POST | other | `matchDeliveryRows` | `/pilot/receiving` | no |  | Read in effect; no database write seen. |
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
| Sign out | `src/app/api/pilot/session/route.ts` | DELETE | permissions | `endSessions`, `clearSessionCookies` | `/pilot`, `/pilot/account`, and the settings menu on every `/pilot` page | no |  | Ends this device's session, or with `scope=everywhere` every session of the account, then clears the session cookie. |
| Change your password | `src/app/api/pilot/account/password/route.ts` | POST | permissions | `setPassword`, `endSessions` | `/pilot/account` | no |  | The signed-in person's own password only, after checking the current one. Signs out their other devices. |
| Ask for a password link | `src/app/api/pilot/session/recovery/route.ts` | POST | other | `recoveryRequestRoute` (Supabase `resetPasswordForEmail`) | `/login/forgot` | no |  | Signed-out person; the same answer for every address. |
| Set a new password | `src/app/api/pilot/session/recovery/password/route.ts` | POST | permissions | Supabase `verifyOtp`, `setPassword`, `endSessions` | `/login/reset` | no |  | Uses up the link and sets the password in one request; keeps nothing, signs the account out everywhere and this browser out. |
| Create a restaurant | `src/app/api/pilot/setup/route.ts` | POST | permissions, other | `createRestaurant` (`pilot_setup_create_restaurant`) | `/pilot/setup` | no |  | Person action; one business, its first venue and places, and the creator's owner access. Keyed for retries. |
| Add or rename a venue | `src/app/api/pilot/setup/venues/route.ts` | POST | other | `addVenue`, `updateVenue` (`pilot_setup_add_venue`, `pilot_setup_update_venue`) | `/pilot/setup` | no |  | Owner only. |
| Add wines to the list | `src/app/api/pilot/setup/wines/route.ts` | POST | catalog | `addWines` (`pilot_setup_add_wines`) | `/pilot/setup` | no |  | Owner only; up to 200 wines, approved at one venue. |
| Bring in a cellar from a file | `src/app/api/pilot/setup/cellar-import/route.ts` | POST | stock, money, catalog | `importCellar` (`pilot_import_cellar`) | `/pilot/setup` | no |  | Owner only; up to 200 rows a send, each a listed wine and one delivery. A row sent again adds nothing. |
| Change a venue's settings | `src/app/api/pilot/setup/venue-settings/route.ts` | POST | other | `saveVenueSettings` (`pilot_setup_save_venue_settings`) | `/pilot/setup/venue` | no |  | Owner only; time zone, start of day and currency. |
| Give or change access | `src/app/api/pilot/team/route.ts` | POST | permissions | `setTeamAccess` (`pilot_team_set_access`) | `/pilot/team` | no |  | Owner only; existing accounts by email. |
| Remove access | `src/app/api/pilot/team/revoke/route.ts` | POST | permissions | `revokeTeamAccess` (`pilot_team_revoke`) | `/pilot/team` | no |  | Owner only; never the last owner. |
| Make a member account, join, change one's own profile, or follow someone | `src/app/api/pilot/people/route.ts` | POST | permissions, other | `createDoor` (`open_member_signup`, Supabase `admin.createUser`, `join_terroir`); `createMember` (`join_terroir`, `save_member_profile`, `confirm_member_age`, `set_member_consent`, `follow_member`, `unfollow_member`, `answer_follow`, `remove_follower`) | `/pilot/people/join`, `/pilot/people/me`, `/pilot/people` | no |  | Person action. `create_account` writes the announced account id and an Auth account without a restaurant, then joins it in a session that it ends itself. `join` writes the signed-in person's profile, age answer, agreement to the member terms, personal cellar and their own access to it. `save_profile` writes their name and who can see it, `confirm_age` and `set_consent` add one answer. `follow`, `unfollow`, `answer_follow` and `remove_follower` write only the follow between that person and one other. `delete_account` answers 503, and so does everything until the database has migration 0202. |
| Block, mute or report someone, or decide a report as a moderator | `src/app/api/pilot/safety/route.ts` | POST | permissions, other | `createContact` (`set_member_contact`, `report_content`, `decide_case`) | `/pilot/people`, `/pilot/safety`, `/pilot/safety/desk` | no |  | Person action. `block`, `unblock`, `mute` and `unmute` write only the signed-in person's own list, and a block also ends follows and waiting requests between the two. `report` adds one report with a copy of the reported words. `decide` is for a moderator alone: it adds one decision to a case, which can hide what was reported, or warn or suspend the person who wrote it, and tells them. |
| Add a wine page or a vintage, or link one's own wine to a page | `src/app/api/pilot/wines/route.ts` | POST | other | `createWineCommands` (`add_wine_page`, `add_wine_vintage`, `link_own_wine`, `unlink_own_wine`) | `/pilot/wines` (all but `add_vintage`) | no |  | Person action. `add_wine` and `add_vintage` add a page that everyone can read, or a vintage to one, and need a joined member. `link` and `unlink` write only which page one of the person's own wines, or of a restaurant whose stock they manage, belongs to. Adding a wine from the catalog, suggesting a merge, deciding one and checking a page answer 503 until they have a database function. |
| Have the photo of a label read into words | `src/app/api/pilot/label/route.ts` | POST | other | `readLabelPhoto` (`start_label_reading`) | `/pilot/label` (no camera while no reader is set up) | no |  | Person action. No reader is set up, so it refuses every photo with LABEL_READER_OFF and writes nothing. With one it would write one row for the hourly limit: the signed-in member, `read_label` and the time. The photo and its words are kept nowhere. |
| Write a post or a comment, take one's own back, or close a post to fewer readers | `src/app/api/pilot/feed/route.ts` | POST | other | `createFeedCommands` (`create_post`, `delete_post`, `change_audience`, `add_comment`, `delete_comment`) | `/pilot/feed`, `/pilot/feed/post` | no |  | Person action. `create_post` adds one post with its photos, for the readers its author chose, and `add_comment` one comment below a post that its writer can see. Both need a joined member and are refused while a moderator's switch for posts or comments is off. `delete_post` and `delete_comment` take away one's own words and photos. `change_audience` can only choose fewer readers. Each command also keeps its answer, so that a repeated request gets the same one. Changing the words, wines, likes and following are refused until they have a database function. |
| Write a private message, answer or leave a chat, or take one's own message back | `src/app/api/pilot/inbox/route.ts` | POST | other | `createInboxCommands` (`send_message`, `accept_chat`, `leave_chat`, `delete_message`, `mark_chat_seen`) | `/pilot/inbox`, `/pilot/inbox/chat` | no |  | Person action. `send` adds one message with its photos to the chat between two members, and opens that chat when there is none. To somebody who doesn't follow the writer it is a request: one message until they say yes. It needs a joined member and is refused while a moderator's switch for messages is off. `accept` says yes to a request. `leave` says no, or ends the chat for the person who leaves. `delete` takes away one's own words and photos. `seen` moves the mark of what the person has read. Each command but `seen` also keeps its answer, so that a repeated request gets the same one. `notices_seen` is refused until there are notices. |
| Mark a lesson as done or not done, or write, change or remove a lesson as a moderator | `src/app/api/pilot/learn/route.ts` | POST | other | `createLearnCommands` (`save_lesson_progress`, `write_lesson`) | `/pilot/learn`, `/pilot/learn/lesson` | no |  | Person action. `finish` and `unfinish` write only which lessons the signed-in person finished, which nobody else can see. `publish`, `revise` and `remove` are for a moderator alone, who writes for Terroir: a new lesson, a new version of one, or the end of one with the words of all its versions. The first two are refused while the switch for lessons is off. A lesson by a producer is refused until a page can write one. Each command also keeps its answer, so that a repeated request gets the same one. |
| Add a producer's page, claim it, run its team and change its words, or decide a claim as a moderator | `src/app/api/pilot/producers/route.ts` | POST | other | `createProducerCommands` (`write_producer`) | `/pilot/producers`, `/pilot/producers/manage` | no |  | Person action. `add_page` adds a page that everyone can read, with a name and a country. `claim` and `withdraw_claim` write or take back one's own claim on a page. `save_page` changes the words of a page for its managers. `invite`, `withdraw_invite`, `set_role` and `remove_member` are a manager's. `answer_invite` and `leave` are a person's own, and when the last manager leaves, the team ends. `decide_claim` and `end_team` are for a moderator alone, who is no party to the page: a yes starts a team, and a claim found false takes away what its team wrote on the page. Adding, claiming, changing and inviting are refused while the switch for producer pages is off. Each act for a page also writes a row of its team's history, and each command keeps its answer, so that a repeated request gets the same one. Photos on a page are refused, and nobody can post or answer messages as a page yet. |
| Write, change or delete one's own review of a wine, or add or delete a price one saw | `src/app/api/pilot/reviews/route.ts` | POST | other | `createReviewsCommands` (`write_wine_review`, `write_wine_price`) | `/pilot/wines` | no |  | Person action. `write_review` writes one's own stars and words about a wine or one of its vintages, for the readers one chose, and a change keeps the version before it for its writer. `add_price` adds what one bottle cost, where and on which day; readers are not told who added it. Both need a joined member and are refused while a moderator's switch for reviews or prices is off. `delete_review` and `delete_price` take away one's own, with every earlier version. Each command also keeps its answer, so that a repeated request gets the same one. None of it touches a cellar, a stock record or a price in a restaurant. |
| Watch a wine, stop watching it, or mark its story as read | `src/app/api/pilot/story/route.ts` | POST | other | `createStoryCommands` (`set_wine_watch`, `mark_story_read`) | `/pilot/story`, `/pilot/wines` | no |  | Person action. `watch` and `unwatch` write only which wines the signed-in person watches, and `mark_read` how far they have read the story of one of them. Nobody else can see any of it, and the story itself is only read. Each needs a joined member. Each command but `mark_read` also keeps its answer, so that a repeated request gets the same one. |
| List one of one's own sealed bottles, ask about a listing, or make, take back or answer an offer | `src/app/api/pilot/market/route.ts` | POST | other | `createMarketCommands` (`save_listing`, `end_listing`, `send_enquiry`, `answer_enquiry`, `make_offer`, `settle_offer`) | `/pilot/market`, `/pilot/market/listing` | no |  | Person action. `create_listing`, `change_listing`, `end_listing` and `reopen_listing` write one's own listing of one sealed bottle. They change no stock: a sold bottle stays in the collection. `enquire` asks the seller once per listing. `make_offer` and `withdraw_offer` are the buyer's, `decline_offer` and `accept_offer` the seller's. A yes closes the other offers, and like `answer_enquiry` opens a chat between the two. Nothing takes a payment or ships: the two finish the sale outside Terroir. All but ending, declining and taking back need a joined member with a current age answer, and are refused while a moderator's switch for listings or for enquiries is off. Showing entries of the bottle's history is refused until a later migration. Each command also keeps its answer, so that a repeated request gets the same one. |
| Map one's own racks and fridges, or say which bottle is in which slot | `src/app/api/pilot/storage/route.ts` | POST | other | `createStorageCommands` (`run_storage_command`) | `/pilot/storage`, `/pilot/storage/unit` | no |  | Person action. `create_unit`, `change_unit` and `delete_unit` write the map of one rack, fridge or bin in the signed-in person's own cellar, with its photo. `arrange` puts bottles in slots, moves them or takes them out. A change that removes slots, or deleting the map, takes their bottles out too. Each step goes into the bottle's slot history. A photo that was replaced, or whose map was deleted, is deleted when nothing else uses it. Each command also keeps its answer, so that a repeated request gets the same one. None of them changes stock: a bottle stays in the place where the collection recorded it, and deleting a map deletes no bottle. |
| Open, pour, throw away or finish one's own bottle, or undo a pour | `src/app/api/pilot/bottles/route.ts` | POST | stock | `createBottleCommands` (`pilot_commit_physical_service`) | `/pilot/bottles` | no |  | Person action. `open`, `pour`, `waste`, `close` and `undo` each write one event of the stock ledger for one bottle in the signed-in person's own cellar. `open` also takes the bottle out of its slot, and adds that to its slot history. Taking a bottle out, putting it back, notes about its past and a corrected year answer 503 until they have a database function. |
| Add or delete a photo | `src/app/api/pilot/media/route.ts` | POST | other | `storePhoto` (`start_media_upload`, `finish_media_upload`), `deletePhoto` (`delete_media`), `removeDeletedFiles` (`claim_media_removals`, `confirm_media_removed`) | none yet | no |  | Person action. `upload` stores one photo of the signed-in person's own, written again without its location and camera data. `delete` takes their own photo off every item. After either one, the server removes the files of a few photos that were deleted at least an hour before, or that nothing used within a day. |
| Run an assistant turn | `src/app/api/pilot/agent/turn/route.ts` | POST | other | `createProposalOnlyWriter` | any `/pilot` page where Ask Terroir opens (`isAskAvailable`) | yes | `receive.commit`, `receive.commit_prepared_cost`, `count.commit` | Creates at most one proposal row through the propose-only writer, a receive or an exact count (`count.commit`, outside `PROPOSAL_KINDS`). No stock change. |
| Forget a conversation | `src/app/api/pilot/agent/conversations/[id]/route.ts` | DELETE | other | `createConversationStore` (`pilot_agent_conversation_forget`) | any `/pilot` page where Ask Terroir opens (`isAskAvailable`) | no |  | Person action; deletes the caller's own conversation and its turns. Proposals and stock are untouched. |
| Create a proposal | `src/app/api/pilot/agent/proposals/route.ts` | POST | other | `proposeReceiving`, `proposeCount`, `createProposalDesk` | none on main | yes | `receive.commit`, `receive.commit_prepared_cost`, `count.commit` | Creates one proposal row through the propose-only writer, a receive or an exact count (`count.commit`, outside `PROPOSAL_KINDS`). No stock change. |
| Confirm a proposal | `src/app/api/pilot/agent/proposals/confirm/route.ts` | POST | stock, money | `createAnyProposalDesk` | `/pilot/today`, and any `/pilot` page where Ask Terroir opens (`isAskAvailable`) | no |  | Person action; executes a receiving proposal, or a count proposal through the exact count writers. |
| Reject a proposal | `src/app/api/pilot/agent/proposals/reject/route.ts` | POST | other | `createAnyProposalDesk` | `/pilot/today`, and any `/pilot` page where Ask Terroir opens (`isAskAvailable`) | no |  | Person action; sets proposal state. |
| Undo a proposal | `src/app/api/pilot/agent/proposals/undo/route.ts` | POST | stock | `createAnyProposalDesk` | `/pilot/today`, and any `/pilot` page where Ask Terroir opens (`isAskAvailable`) | no |  | Person action; undoes an executed receiving proposal, or a count proposal through a compensating exact count. |

## Outside the map

The Clearing cases table says which files a row or an exclusion clears.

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
- `src/app/api/pilot/clubs/`: Consumer route, not connected yet: it answers 503 and writes nothing. The assistant has no transport to it.
- `src/app/api/pilot/age/`: A visitor's own answer about their age. It sets one signed cookie in that browser, writes no row and changes no account. The assistant has no transport to it.
- `src/app/api/dev-login/`: Development sign-in bypass: it answers 404 in production, `src/proxy.ts` answers 404 for it because `src/lib/pilot/route-policy.ts` does not list it, and the assistant has no transport to it.
- `src/app/auth/`: Account state (sign-out route, password reset server action), not a pilot write. `src/proxy.ts` answers 404 for these paths, and the assistant has no transport to them.
- `src/app/login/`: Sign-in server actions. `src/proxy.ts` answers 404 to a server action post to `/login`; pilot sign-in is the `Sign in` row. The assistant has no transport to them.

## Clearing cases

`src/test/contracts/agent-action-map.clearing.test.ts` runs each case below
through `coverageFailures` and `routeMethodFailures` (`src/test/contracts/agent-action-map.helpers.ts`; the second reads the
shared route inventory, `scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) in a temporary tree
and asserts the outcome shown. Every case also holds `src/app/api/pilot/zz-base/route.ts` (a `POST` export) with a
`POST` row, so the route inventory runs, as it does on the real tree, and the file every probe root holds:
`src/app/api/pilot/zz-probe-ok/route.ts`, `"export async function GET() {}\n"`.

| Case | Files | Rows | Exclusions | Outcome |
| --- | --- | --- | --- | --- |
| route.ts under src/app/api: a row for each write method | `src/app/api/pilot/zz/route.ts`: `POST` and `DELETE` exports | `POST` `src/app/api/pilot/zz/route.ts`; `DELETE` `src/app/api/pilot/zz/route.ts` | none | passes |
| route.ts under src/app/api: a write method without a row | `src/app/api/pilot/zz/route.ts`: `POST` and `DELETE` exports | `POST` `src/app/api/pilot/zz/route.ts` | none | fails: `write method has no row: DELETE src/app/api/pilot/zz/route.ts` |
| route.ts under src/app/api: a row for a method it does not export | `src/app/api/pilot/zz/route.ts`: a `POST` export | `POST` `src/app/api/pilot/zz/route.ts`; `PUT` `src/app/api/pilot/zz/route.ts` | none | fails: `row method is not exported: PUT src/app/api/pilot/zz/route.ts` |
| route.ts under src/app/api: neither a row nor an exclusion | `src/app/api/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | none | fails: `unclassified write file: src/app/api/pilot/zz/route.ts` |
| route.ts under src/app/api, marker only: a server action row | `src/app/api/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/api/pilot/zz/route.ts` | none | passes |
| route.ts under src/app/api, marker only: a file-exact exclusion | `src/app/api/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/pilot/zz/route.ts` (file) | passes |
| route.ts under src/app/api, marker only: a folder exclusion | `src/app/api/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/pilot/zz/` (folder) | passes |
| route.ts under src/app/api, no server action: a server action row | `src/app/api/pilot/zz/route.ts`: a `GET` export and `POST` in a `fetch` call, no server action | `server action` `src/app/api/pilot/zz/route.ts` | none | fails: `row file is not a write file: server action src/app/api/pilot/zz/route.ts` |
| route.ts under src/app/api, POST export: only a server action row | `src/app/api/pilot/zz/route.ts`: a server action directive and a `POST` export | `server action` `src/app/api/pilot/zz/route.ts` | none | fails: `write method has no row: POST src/app/api/pilot/zz/route.ts` |
| route.ts under src/app/api, POST export: a file-exact exclusion | `src/app/api/pilot/zz/route.ts`: a `POST` export | none | `src/app/api/pilot/zz/route.ts` (file) | fails: `exclusion names a route file with a write method: POST src/app/api/pilot/zz/route.ts` |
| route.ts under src/app/api, POST export: a folder exclusion | `src/app/api/pilot/zz/route.ts`: a `POST` export | none | `src/app/api/pilot/zz/` (folder) | passes |
| route.tsx, marker only: a server action row alone | `src/app/zz/route.tsx`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/zz/route.tsx` | none | fails: `route inventory does not read the rowed file: src/app/zz/route.tsx` |
| route.tsx, marker only: a file-exact exclusion | `src/app/zz/route.tsx`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz/route.tsx` (file) | passes |
| route.tsx, marker only: a folder exclusion | `src/app/zz/route.tsx`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz/` (folder) | passes |
| route.tsx, marker only: a file-exact exclusion with a blank reason | `src/app/zz/route.tsx`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz/route.tsx` (file, blank reason) | fails: `exclusion has no reason: src/app/zz/route.tsx` |
| route.tsx, no write word: a server action row alone | `src/app/zz/route.tsx`: a `GET` export and an inline server action, no write word | `server action` `src/app/zz/route.tsx` | none | passes |
| route.js under src/app/api, marker only: a server action row alone | `src/app/api/zz/route.js`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/api/zz/route.js` | none | fails: `route inventory does not read the rowed file: src/app/api/zz/route.js` |
| route.js under src/app/api, marker only: a file-exact exclusion | `src/app/api/zz/route.js`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/zz/route.js` (file) | passes |
| route.js under src/app/api, marker only: a folder exclusion | `src/app/api/zz/route.js`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/zz/` (folder) | passes |
| route.js under src/app/api, marker only: a file-exact exclusion with a blank reason | `src/app/api/zz/route.js`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/zz/route.js` (file, blank reason) | fails: `exclusion has no reason: src/app/api/zz/route.js` |
| route.js under src/app/api, no write word: a server action row alone | `src/app/api/zz/route.js`: a `GET` export and an inline server action, no write word | `server action` `src/app/api/zz/route.js` | none | passes |
| route.ts outside src/app/api, marker only: a server action row alone | `src/app/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/pilot/zz/route.ts` | none | fails: `route inventory does not read the rowed file: src/app/pilot/zz/route.ts` |
| route.ts outside src/app/api, marker only: a file-exact exclusion | `src/app/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/pilot/zz/route.ts` (file) | passes |
| route.ts outside src/app/api, marker only: a folder exclusion | `src/app/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/pilot/zz/` (folder) | passes |
| route.ts outside src/app/api, marker only: a file-exact exclusion with a blank reason | `src/app/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/pilot/zz/route.ts` (file, blank reason) | fails: `exclusion has no reason: src/app/pilot/zz/route.ts` |
| route.ts outside src/app/api, no write word: a server action row alone | `src/app/pilot/zz/route.ts`: a `GET` export and an inline server action, no write word | `server action` `src/app/pilot/zz/route.ts` | none | passes |
| route.jsx, marker only: a server action row alone | `src/app/zz-jsx/route.jsx`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/zz-jsx/route.jsx` | none | fails: `route inventory does not read the rowed file: src/app/zz-jsx/route.jsx` |
| route.jsx, marker only: a file-exact exclusion | `src/app/zz-jsx/route.jsx`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz-jsx/route.jsx` (file) | passes |
| route.jsx, marker only: a folder exclusion | `src/app/zz-jsx/route.jsx`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz-jsx/` (folder) | passes |
| route.jsx, marker only: a file-exact exclusion with a blank reason | `src/app/zz-jsx/route.jsx`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz-jsx/route.jsx` (file, blank reason) | fails: `exclusion has no reason: src/app/zz-jsx/route.jsx` |
| route.jsx, no write word: a server action row alone | `src/app/zz-jsx/route.jsx`: a `GET` export and an inline server action, no write word | `server action` `src/app/zz-jsx/route.jsx` | none | passes |
| route.mjs, marker only: a server action row alone | `src/app/zz-mjs/route.mjs`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/zz-mjs/route.mjs` | none | fails: `route inventory does not read the rowed file: src/app/zz-mjs/route.mjs` |
| route.mjs, marker only: a file-exact exclusion | `src/app/zz-mjs/route.mjs`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz-mjs/route.mjs` (file) | passes |
| route.mjs, marker only: a folder exclusion | `src/app/zz-mjs/route.mjs`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz-mjs/` (folder) | passes |
| route.mjs, marker only: a file-exact exclusion with a blank reason | `src/app/zz-mjs/route.mjs`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz-mjs/route.mjs` (file, blank reason) | fails: `exclusion has no reason: src/app/zz-mjs/route.mjs` |
| route.mjs, no write word: a server action row alone | `src/app/zz-mjs/route.mjs`: a `GET` export and an inline server action, no write word | `server action` `src/app/zz-mjs/route.mjs` | none | passes |
| route.ts under src/app/api, a server action and no HTTP method: a server action row | `src/app/api/pilot/zz/route.ts`: a server action directive | `server action` `src/app/api/pilot/zz/route.ts` | none | throws `APIINV006` |
| route.ts outside src/app/api, marker only: a file-exact exclusion does not cover route.tsx beside it | `src/app/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment; `src/app/zz/route.tsx`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/zz/route.ts` (file) | fails: `unclassified write file: src/app/zz/route.tsx` |
| route.tsx, POST export: a POST row | `src/app/zz/route.tsx`: a `POST` export | `POST` `src/app/zz/route.tsx` | none | fails: `route inventory does not read the rowed file: src/app/zz/route.tsx` |
| route.tsx, POST export: a file-exact exclusion | `src/app/zz/route.tsx`: a `POST` export | none | `src/app/zz/route.tsx` (file) | passes |
| route.ts outside src/app/api, POST export: a folder exclusion | `src/app/pilot/zz/route.ts`: a `POST` export | none | `src/app/pilot/zz/` (folder) | passes |
| a server action file: a server action row | `src/lib/zz-action.ts`: a server action directive | `server action` `src/lib/zz-action.ts` | none | passes |
| a server action file: neither a row nor an exclusion | `src/lib/zz-action.ts`: a server action directive | none | none | fails: `unclassified write file: src/lib/zz-action.ts` |
| a server action file: a write method row | `src/lib/zz-action.ts`: a server action directive | `POST` `src/lib/zz-action.ts` | none | fails: `row file is not a write file: POST src/lib/zz-action.ts`; `server action file has no server action row: src/lib/zz-action.ts`; `route inventory does not read the rowed file: src/lib/zz-action.ts` |
| route.ts under src/app/api, directive and POST export: a POST row and a server action row | `src/app/api/pilot/zz/route.ts`: a server action directive and a `POST` export | `POST` `src/app/api/pilot/zz/route.ts`; `server action` `src/app/api/pilot/zz/route.ts` | none | passes |
| route.ts under src/app/api, directive and POST export: a POST row only | `src/app/api/pilot/zz/route.ts`: a server action directive and a `POST` export | `POST` `src/app/api/pilot/zz/route.ts` | none | fails: `server action file has no server action row: src/app/api/pilot/zz/route.ts` |
| route.tsx, directive and POST export: a POST row and a server action row | `src/app/zz/route.tsx`: a server action directive and a `POST` export | `POST` `src/app/zz/route.tsx`; `server action` `src/app/zz/route.tsx` | none | fails: `route inventory does not read the rowed file: src/app/zz/route.tsx` |
| route.tsx, directive and POST export: a file-exact exclusion | `src/app/zz/route.tsx`: a server action directive and a `POST` export | none | `src/app/zz/route.tsx` (file) | passes |
| an exclusion that covers no write file | `src/app/api/pilot/zz/route.ts`: a `POST` export | `POST` `src/app/api/pilot/zz/route.ts` | `src/app/api/pilot/zz-none/` (folder) | fails: `stale exclusion: src/app/api/pilot/zz-none/` |
| a file both rowed and excluded | `src/app/api/pilot/zz/route.ts`: a `POST` export | `POST` `src/app/api/pilot/zz/route.ts` | `src/app/api/pilot/zz/` (folder) | fails: `write file both rowed and excluded: src/app/api/pilot/zz/route.ts` |
| a file under two exclusions | `src/app/api/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/pilot/zz/route.ts` (file); `src/app/api/pilot/zz/` (folder) | fails: `write file under more than one exclusion: src/app/api/pilot/zz/route.ts` |
| a file-exact exclusion with a blank reason | `src/app/api/pilot/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/pilot/zz/route.ts` (file, blank reason) | fails: `exclusion has no reason: src/app/api/pilot/zz/route.ts` |
| a file-exact exclusion does not cover a sibling server action file | `src/app/api/pilot/zz/route.ts`: a `GET` export and `POST` in a comment; `src/app/api/pilot/zz/actions.ts`: a server action directive | none | `src/app/api/pilot/zz/route.ts` (file) | fails: `unclassified write file: src/app/api/pilot/zz/actions.ts` |
| a file-exact exclusion does not cover a child route file | `src/app/api/pilot/zz/route.ts`: a `GET` export and `POST` in a comment; `src/app/api/pilot/zz/facts/route.ts`: a `POST` export | none | `src/app/api/pilot/zz/route.ts` (file) | fails: `unclassified write file: src/app/api/pilot/zz/facts/route.ts` |
| a parallel-route slot under src/app/api: a server action row | `src/app/api/@s/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/api/@s/zz/route.ts` | none | throws `APIINV001` |
| a parallel-route slot under src/app/api: a file-exact exclusion | `src/app/api/@s/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/@s/zz/route.ts` (file) | throws `APIINV001` |
| a parallel-route slot under src/app/api: a folder exclusion | `src/app/api/@s/zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/@s/zz/` (folder) | throws `APIINV001` |
| a private folder under src/app/api: a server action row | `src/app/api/_zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | `server action` `src/app/api/_zz/route.ts` | none | throws `APIINV001` |
| a private folder under src/app/api: a file-exact exclusion | `src/app/api/_zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/_zz/route.ts` (file) | throws `APIINV001` |
| a private folder under src/app/api: a folder exclusion | `src/app/api/_zz/route.ts`: a `GET` export, an inline server action and `POST` in a comment | none | `src/app/api/_zz/` (folder) | throws `APIINV001` |

The exact text of each probe file content:

- a `POST` export: `"export async function POST() { return new Response(null, { status: 204 }); }\n"`
- `POST` and `DELETE` exports: `"export async function POST() { return new Response(null, { status: 204 }); }\nexport async function DELETE() { return new Response(null); }\n"`
- a server action directive and a `POST` export: `"\"use server\";\nexport async function POST() { return new Response(null, { status: 204 }); }\n"`
- a `GET` export, an inline server action and `POST` in a comment: `"export async function GET() { return new Response(null); }\nasync function save() {\n  \"use server\";\n}\n// POST goes elsewhere\n"`
- a `GET` export and an inline server action, no write word: `"export async function GET() { return new Response(null); }\nasync function save() {\n  \"use server\";\n}\n"`
- a `GET` export and `POST` in a `fetch` call, no server action: `"export async function GET() { return new Response(null); }\nexport const load = (u: string) => fetch(u, { method: \"POST\" });\n"`
- a `GET` export and `POST` in a comment: `"// the child takes POST\nexport async function GET() { return new Response(null); }\n"`
- a server action directive: `"\"use server\";\nexport async function save() {}\n"`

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
- The method column is checked by the shared route inventory, which reads only files named `route.ts` under `src/app/api`. For a route file of another name or place, see "Clearing cases" above.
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
- `src/test/contracts/agent-action-map.data.ts`: Row `Run an assistant turn` names the propose-only writer by function, a line in the list of limits names the client's markers, and the scope paragraph names `proposalOnlyFetch`.
- `src/test/contracts/agent-action-map.helpers.ts`: This check's own marker list.
- `src/types/database.ts`: Generated database types name every function, including the propose function.
