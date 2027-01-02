# Consumer build plan

Date: 2026-12-26. Status: active. This file is the plan and the specs for the consumer side of Terroir.
Two independent plans were merged into it and the result was audited before work started.
Everything here is local and uses invented data. Nothing in this plan allows hosting, payment, outside messages or a live model.

## 1. Goal

Let anyone map their bottles, follow a wine's story, and share it with people, producers and clubs. Build it in many small parallel PRs, locally, with invented data, while the restaurant side keeps working.

### Definition of done

Run repo commands through `bash scripts/local/candidate-env.sh`, as `AGENTS.md` requires.

1. A new visitor joins, confirms age, signs in and lands in a personal workspace. No restaurant is created for them, and they can't create one. Proof: screenshots and a live test.
2. A person maps a rack from a photo, puts 12 bottles in slots, searches, and sees the right slot lit. Proof: `e2e/pilot-storage.test.ts` and a screenshot.
3. One bottle page shows acquired, moved, placed, opened and finished, in order, each with its source. Proof: screenshot and live test.
4. One wine page shows the same wine from a restaurant list, a private bottle, a post and a listing. The bottle's owner, who also works at the restaurant, sees all four. Another age-confirmed member sees only the post and the listing. A signed-out visitor sees only the post. Proof: live test with all three.
5. A signed-out visitor can read public wine pages, posts, producers and events, and can write nothing. Without the age answer they get the age screen. Proof: a test through the app's own routes with and without the age cookie, plus direct calls with the anon key that are all refused.
6. A blocked person can't see, comment on, message or invite the person who blocked them, through any lane. Proof: `supabase/tests/` block matrix.
7. A report reaches the moderation desk, and a hidden post disappears for everyone. Proof: screenshot and live test.
8. Two people chat, share a wine, and one leaves. Proof: two-browser e2e test.
9. A producer page is claimed, posts an announcement, and shows which person acted. Proof: screenshot and live test.
10. A club runs a tasting with RSVPs, a capacity limit and shared notes. Proof: e2e test.
11. A listing gets an enquiry and an offer, and ends in a "seller handles the sale" handoff. No payment field exists. Proof: e2e test.
12. A lesson can be read and finished, and stays finished after a reload and a new sign-in. Proof: screenshot and live test with real tables.
13. `pnpm manifest:check`, `pnpm downs:check`, `pnpm snapshot:check`, `pnpm db:types --check`, `pnpm db:test:forward` and `pnpm db:test:rollback` pass on a fresh `pnpm db:bootstrap`.
14. A member watches a wine and sees its story in date order, each entry with its source, and a mark on what is new since the last visit. Proof: screenshot and live test.
15. `pnpm exec tsc --noEmit`, `pnpm verify:api-contract`, `pnpm check:file-size`, `node scripts/check-file-cap.mjs` and CI are green. Restaurant tests pass unchanged.

## 2. Schema plan

### The migration bottleneck: the answer

**One lane (S) is the only writer of schema.** That covers `supabase/`, the manifest, the snapshot, `src/types/database.ts`, `scripts/db/`, and `docs/runbooks/`. The SQL suite list and the release runbook collide too, not only the three known files. Any other lane's PR that touches these is sent back.

**Feature lanes write the request, not the SQL.** Each lane's first PR is `port.ts`: zod types for its commands, reads and refusals. Once merged, that file is the schema request.

**Migrations land one PR at a time, in number order.** `scripts/db/migrate.mjs` refuses a database whose history is not an exact prefix of the checkout. A lower number that lands late breaks every stack. So:

- The table below gives each migration's planned number. The rest of this plan uses names. A migration takes the next free number when its PR opens, and its manifest row lands in that PR.
- S has one landing thread and up to two drafting threads. Drafts stay on branches until their turn.
- If the next migration is not ready, an independent one goes first. One that would pass the 500-line limit is split, and the parts keep their place in the order.
- Batches are at most three, because `db:migrate` refuses more than three pending. A thread further behind rebuilds its own stack with `pnpm db:bootstrap --recreate`.
- A change to a landed table is a new migration at the tail. So is any migration from a parked restaurant draft.
- Never use 0112 to 0126. They are reserved for unbuilt tables in the old restaurant model.

**While its tables have not landed**, a lane builds the domain rules, screens and tests against `fake.ts`, an in-memory version of its port. Its route answers 503 "not ready". For screenshots, `TERROIR_PILOT_FAKES=on bash scripts/local/dev-local.sh` lets a route serve the fake. The handler starts with `if (!pilotFakesOn()) return notReady();` from `src/lib/pilot/fakes.ts`, then opens its reader, then loads `fake.ts` with `await import()` in that same function. A production build ignores the switch, and CI and every other wrapped command refuse it. When the migration lands, one PR adds the real adapter, and the same port tests run against both. Pilot adapters use an untyped database client and check rows with zod, so lanes never wait for generated types.

**Generated types.** The generator is pinned to one image digest, which covers arm64 and x86-64, so any thread's machine can regenerate types. It needs Docker's containerd image store ([local stack](../runbooks/local-stack.md) says how to check). CI checks the snapshot and the down files (`src/test/contracts/schema-snapshot.test.ts` and `schema-down-files.test.ts`). It does not check that the types match the schema.

**Access rule for every new table.** Row security is on. `anon` and `authenticated` have no table rights. All access goes through functions with a fixed `search_path` and explicit grants. Writes take an operation key and replay safely. Signed-out reads use a few `public_*` functions that return named columns only. `anon` can't call them: the app server does, with its existing server-only client, after it has checked the age cookie. So nobody can skip the age screen by calling the database directly. That client bypasses row security, so these functions apply the audience rules themselves.

**Later tables extend earlier rules.** `can_see`, `can_contact`, `can_read_media`, the check that moderators don't judge themselves, and the kinds a follow can point at know only the kinds that exist when they land. Each migration that adds a kind of content replaces them to add its own, in the same PR, with matrix rows. An unknown kind is refused. The same holds for follows, suspensions and hidden items: the migration that adds one also replaces the earlier People and Safety functions that must know it. So `member_follows` makes a block end follows and requests and teaches `can_see` about followers. `member_moderation` makes `assert_can_act` and `join_terroir` refuse a suspended person, and `can_see` a hidden item.

| Number | Name | Domain | Tables and functions | Who reads / who writes | Depends on |
|---|---|---|---|---|---|
| 0198 | `member_accounts` | People | `open_member_signup` marks an account before it is made; a marked account gets no restaurant from the sign-up trigger, `pilot_setup_create_restaurant` refuses it, and `pilot_team_set_access` answers TEAM_ACCOUNT_UNAVAILABLE for it | The app server marks. No API role reads the marks. Unmarked accounts behave as before | 0053, 0152, 0175, 0179 |
| 0199 | `member_profiles` | People | `member_profiles`, `age_confirmations`, `member_consents` (append-only, `data_region`); `join_terroir` creates the actor, personal tenant, personal grant (service and collection rights on) and profile | Profile: by its audience. Age and consent: self only. Writes: self | 0152, 0154, `member_accounts` |
| 0200 | `member_profile_commands` | People | Functions to save a profile, change consent, close a profile, find people and read one's own records | Self; finding: joined members | `member_profiles` |
| 0201 | `member_safety` | Safety | `member_blocks`, `member_mutes`, `write_allowances`, `surface_switches`; helpers `assert_can_act`, `can_see`, `can_contact` | Blocks and mutes: read and written by whoever made them. Switches and limits: written by migrations and the local script only | `member_profile_commands` |
| 0202 | `member_follows` | People | `member_follows` (people; pages are added later, and a wine is watched with `wine_watches`); the People functions that must know who follows whom | The two people. Writes: self | `member_safety` |
| 0203 | `member_reports` | Safety | `content_reports` | Reporter and moderators | `member_follows` |
| 0204 | `member_moderation` | Safety | `moderation_actions`, `moderator_grants`, suspensions; `can_review` | Moderators write, never on themselves or on a page or club they belong to | `member_reports` |
| 0205 | `member_media` | Media | `member_media`, `member_media_uses`, private bucket `member-media`; starting, storing and deleting a photo; `attach_media`, `item_photos` | Owner. Only the owner can add a photo to anything | `member_moderation` |
| 0206 | `member_reads` | Media | `can_read_media`, one's own photos, and removing the files of deleted ones; repairs of `member_media` | A photo: its owner, anyone who can see an item that uses it, and moderators for what was reported, never in their own case. One's own: self | `member_moderation`, `member_media` |
| 0207 | `member_safety_reads` | Safety | One's own reports, notices and standing; the desk and one case | One's own: self. Desk and case: moderators, never their own case | `member_moderation`, `member_reads` |
| 0208 | `wine_pages` | Wines | `wine_pages`, `wine_page_editions`; `add_wine_page`, `add_wine_vintage`, `public_wine_page`; `wine_now`, `wine_ids`, `name_wine` for the other lanes | Pages: everyone. Writes: joined members | 0097, `member_moderation`, `member_safety_reads` |
| 0209 | `wine_page_links` | Wines | `wine_page_links`; linking and unlinking one's own wine, and reading one's own links | The owner of the linked wine, both ways | 0146, 0151, 0157, `wine_pages` |
| 0210 | `storage_maps` | Storage | `storage_units` (with its rows), `slot_placements` (current), `slot_events` (append-only); a trigger on `physical_bottles` empties the slot when a bottle moves, is opened, closed or retired | Owning personal tenant only, both ways | 0154, 0157, `member_media`, `member_reads` |
| 0211 | `storage_reads` | Storage | `read_storage`: units, one unit, finding a bottle, loose bottles, places | Owning personal tenant only | `storage_maps`, `member_reads` |
| 0212 | `personal_bottle_history` | Bottles | `read_personal_bottle_history`: one bottle with its receipt, stock and slot events | Bottle owner only | 0157, `storage_reads`, `wine_page_links` |
| 0213 | `posts` | Feed | `posts` with their photos: writing, deleting, the latest ones and one post. Wines on a post, changing a post, the other lists and `notices` with `notify` come in later migrations | By audience and block. Writes: author | `member_safety`, `member_media`, `member_reads`, `personal_bottle_history` |
| 0214 | `comments_reactions` | Feed | `comments`: writing, deleting and reading them. `reactions` (likes) come in a later migration | Same as the post. Writes: members who can see it | `posts` |
| 0215 | `find_wines` | Wines, Label | Finding wine pages by words, facts and years (`public_find_wines`), what they can be browsed by (`public_wine_choices`), and the words of each page; `start_label_reading` with its hourly number. The migrations planned below take later numbers | Finding: everyone. A reading: nobody until a reader is set up, then joined members | `wine_pages`, `member_moderation` |
| 0216 | `conversations` | Inbox | `conversations`, `conversation_members`, `messages`: chats between two people. Notices and `open_chat` come in a later migration | Members of the conversation only | `member_safety`, `member_media`, `wine_pages`, `posts` |
| 0217 | `lessons` | Learn | `lessons`, `lesson_versions`, `lesson_progress`, for lessons by Terroir. Lessons by a producer come in a later migration, after `producer_pages` | Lessons: everyone. Progress: self. Writes: moderators | `member_safety`, `wine_pages`, `comments_reactions` |
| 0218 | `wine_watches` | Story | `wine_watches`; `read_wine_story` joins the wine page, its vintages and the lessons by Terroir that name it. Reviews, posts, tastings and lessons by a producer join it in later migrations, once they name a wine page | Story: by the audience of each entry. Watches: self | `wine_pages`, `lessons` |
| 0219 | `market_listings` | Market | `listings`, `listing_enquiries`, `listing_offers`; a trigger on `physical_bottles` flags the listing when its bottle is opened, closed or retired, and offers check the bottle is still sealed. The copy of the history that a seller chooses to show comes in a later migration | Listings: members. Enquiries and offers: the two sides | `wine_pages`, `personal_bottle_history`, `conversations`, `lessons`; `wine_watches` only for its number |
| 0220 | `producer_pages` | Producers | `producer_pages`, `producer_claims` (an accepted one is the team), `producer_places`, `producer_invites`, `producer_decisions`, `producer_history`, `producer_saves`. Posts, lessons and messages by a page, photos, following a page and labels on own-wine reviews come in later migrations | Pages: everyone. Team, invitations and history: the team. Claims: whoever made them and moderators | `member_safety`, `wine_pages`, `lessons` |
| 0222 | `wine_reviews` | Reviews | `wine_reviews`, `wine_review_versions`, `wine_prices` (what a member paid or saw: amount, currency, shop, day). Ratings from outside Terroir (`wine_statements`: source, licence, confidence) and reviews in a wine's story come in later migrations | Reviews: by audience. Totals and prices: everyone, and a price names nobody. Writes: self | `member_safety`, `wine_pages`, `producer_pages` |
| 0223 | `xwines_search` | Wines | A tidied copy of each X-Wines entry with its words, kept by a trigger. `public_find_wines` answers entries after the pages, and `add_wine_page` makes a page from one. LWIN comes in a later migration | Finding: everyone. Adding: joined members | 0131, `find_wines` |
| 0224 | `xwines_entry` | Wines | `public_wine_entry`: one X-Wines entry with its facts, vintages, taste words, dishes and the ratings that came with it | Everyone | `xwines_search` |
| 0225 | `scope_check_plans` | All | `pilot_stock_scope_visible`, `scope_visible`, `scope_capability` and `current_actor_id` of 0152 and 0154 keep their query plan, so row security answers a large cellar about thirty times faster. No rule changes | As before | 0152, 0154 |
| 0226 | `personal_bottles_of_wine` | Bottles | `read_my_bottles_of_wine`: one's own bottles of a wine, for its wine page | Bottle owner only | `personal_bottle_history`, `wine_page_links` |
| 0227 | `personal_bottle_out` | Bottles | `take_out_personal_bottle`: a sealed bottle leaves a collection with a reason, and can be put back | Bottle owner only | `personal_bottle_history`, `wine_page_links` |
| 0228 | `personal_wine_year` | Bottles | `collection_year_corrections` (append-only); `correct_personal_wine_year` corrects the year of a wine in a collection, for all its bottles | Bottle owner only | `personal_bottle_out` |
| 0229 | `notices` | Inbox | `notices`, `notice_marks`, with `notify` and `forget_notice` for the other lanes; the list, and the mark of what was seen. Follows and comments give theirs in it | Whoever it is for | `member_follows`, `comments_reactions`, `conversations` |
| 0230 | `personal_bottles_gone` | Bottles | `read_my_gone_bottles`: one's own bottles that were taken out or that a count did not find | Bottle owner only | `personal_bottle_out` |
| 0231 | `post_wines` | Feed | `post_items`: up to twelve wines on a post; the list of posts that name a wine; and what a visitor reads: the newest posts, those of a wine, one post and its comments | By audience and block; a post for everyone: visitors too, through the app server. Writes: author only | `posts`, `comments_reactions`, `wine_pages` |
| 0232 | `producer_posts` | Feed, Producers | `posts` by a producer's page, with the team that wrote them; the list of a page; who wrote or deleted one, in the team's history | By audience, whoever wrote it; a post for everyone: visitors too. Writes: the team that runs the page | `post_wines`, `producer_pages`, `notices` |
| 0233 | `market_follow_ups` | Market | Market's own notices, given at commit through `coming_notices`; a listing that follows a corrected year, with `wine_changed` on an offer that was accepted; the order of the locks in `save_listing` | As `market_listings` | `market_listings`, `personal_wine_year`, `notices` |
| 0234 | `story_sources` | Story | Reviews and posts in a wine's story, and one's own entries marked as such. Functions and two indexes. Tastings join with `story_tastings` | By the audience of each entry | `wine_watches`, `wine_reviews`, `producer_posts` |
| 0235 | `clubs` | Clubs | `clubs`, `club_members` (asked, invited, member, organiser), `club_removals`, `club_endings`; `club_place` for the other lanes. Its tastings are `club_events`, and its room in the Inbox is `club_rooms` | A club that isn't private: everyone. Private: those who are in it or invited. Writes: organisers, and each person their own place | `notices`, `member_media` |
| 0236 | `club_events` | Clubs | `club_events`, `event_rsvps`, `event_wines`, `event_notes` | By event audience. Attendee list and exact address: organisers and currently accepted, unblocked guests, checked on every read | `wine_reviews`, `clubs` |
| 0237 | `bottle_claims` | Bottles | `bottle_claims` (append-only): what an owner says of a bottle's past; its migration adds them to the history of 0212 | Bottle owner only | `personal_bottle_history` |
| 0238 | `member_check_plans` | All | The 22 small functions that `can_see` asks keep their query plan, so each of those checks takes less than half of the time, and many an eighth. No rule changes | As before | `member_safety`, `club_events` |
| 0239 | `wine_merges` | Wines | Joining two pages of the same wine, and a moderator's check of a page | Pages: everyone. Asking: joined members. Deciding: moderators | `wine_pages`, `member_moderation` |
| 0240 | `member_records` | Feed, Reviews, Bottles | For a copy of one's own data: one's posts, comments and followed wines; one's reviews with their earlier versions, and prices; and every bottle with its history. `producer_follows` and `item_likes` add their lines | Self | `posts`, `wine_reviews`, `bottle_claims` |
| 0241 | `unsigned_items` | Safety, Market | A suspension over something without its writer's name on it pauses no listing, and its lift turns no report, because readers don't see who wrote it | No table | `member_moderation`, `market_listings`, `producer_posts` |
| 0242 | `person_posts` | Feed, Safety | One person's posts as a list; one person's comments as a list; a moderator's own allowance for reports; no real id on a comment that isn't shown. Before posts and comments are switched on | Posts: by their audience, visitors too; never one by a producer's page. Comments: moderators | `posts`, `comments_reactions`, `member_moderation`, `producer_posts` |
| 0243 | `producer_lessons` | Learn, Producers | Lessons by a producer's page: the page and its team on `lessons`, and who wrote one in the team's history alone | Lessons: everyone, while their page is shown. Writes: the page's team | `lessons`, `producer_posts`, `wine_merges` |
| 0244 | `story_tastings` | Story, Clubs, Learn | The tastings of `club_events` and the lessons of producers' pages in a wine's story, and a list of watched wines that stays fast with many new entries | No table. As each event and lesson | `story_sources`, `club_events`, `producer_lessons` |
| 0245 | `listing_history` | Market | `listing_history`: the lines of a bottle's history that a seller shows with a listing, copied when the listing is saved | As the note of the listing | `market_listings`, `bottle_claims` |
| 0246 | `page_chats` | Inbox, Producers, Photos | Chats between a person and the team that runs a producer's page: a kind of `conversations`, and `page_chats` with the page, the team, the person and two marks of what was seen; `closed_apart`: the blocks and mutes that stood when such a person closed their profile; `read_page_chats`, `read_chat_with_page`; the functions of the inbox learn them. A photo on a producer's page, its posts and its answers has no other use | The person who wrote, and the team that runs the page now. The person never learns who answered | `conversations`, `member_media`, `producer_lessons` |
| 0247 | `club_rooms` | Inbox, Clubs | `club_rooms`, `room_marks`: one room for each club, a kind of `conversations`, with `read_room` and the functions of the inbox that learn it. Somebody who was put out can still report what they could read. A note on a wine of a tasting isn't shown to whoever muted its writer | Who is in the club now, from when they came in. A mark: the person | `page_chats`, `clubs`, `club_events` |
| 0248 | `producer_follows` | Feed, Producers | `producer_follows`: following a producer's page. The audience `followers` for a page's posts, which their writer can set later too, and the list `following`. The lists of posts, the story of a wine and the copy of one's own data learn it | Who follows a page: the person, and no number either. Posts: by their audience, and the team that runs the page now reads them too | `member_follows`, `producer_posts`, `member_records`, `story_tastings` |
| 0249 | `producer_photos` | Producers, Photos | Photos on a producer's page and on its posts | As the page and the post | `member_media`, `producer_posts` |
| 0250 | `item_likes` | Feed | Likes of posts and comments: one row for a person and an item, and the real number in every answer that has one | The number: whoever sees the item. The rows: nobody. Writes: self | `comments_reactions`, `notices` |
| 0251 | `merged_names` | Wines | The names of a page that became part of another go on finding the wine: in the search, and in the question whether a page with these names is there already | As `find_wines` | `wine_merges`, `find_wines` |

**Switches.** Every surface that accepts public content (posts, comments, reviews, chat, producer posts, clubs, events, listings, lessons) starts switched off in `surface_switches`, and its write functions refuse while it is off. A surface is switched on only when its content can be reported, a block works on it, a moderator can hide it, and tests prove direct calls are refused.

**How a wine page is one thing.** `wine_pages` has one stable id. It points at one `canonical_wines` row, or at none for a wine nobody has catalogued yet. Vintages are `wine_page_editions`, including "non-vintage". An unknown vintage has no edition: the edition id is null. Posts, reviews, listings, events and lessons store the page id, and an edition id if known. They never store a wine name as identity.

Today a collector's wine gets its own private random identity. So restaurant and collector wines join through `wine_page_links`, from a pilot release to a page, with status, who confirmed it and when. A link has no source or confidence, because only a person makes one. The link checks that the caller owns the wine, through its package or the restaurant's approval. A typed name only suggests a link; a person confirms it. When two pages merge, the old one keeps a pointer. A link never reveals who owns a bottle.

## 3. Lanes

**Path rule.** "Set `x`" means `src/domains/pilot/x/`, `src/adapters/pilot/x/`, `src/app/pilot/x/`, `src/app/api/pilot/x/` and `e2e/pilot-x.test.ts`. CI already lints the `src` folders. An `e2e` file runs only if P has registered it, and P has registered six: `people`, `storage`, `inbox`, `clubs`, `market` and `feed`. `pilot-storage.test.ts` also holds the journeys of one bottle, because they start from the same cellar. Run one with `pnpm verify:phase e2e/pilot-x.test.ts`; `e2e/two-people.ts` gives a test two signed-in people, and `e2e/sound-page.ts` checks a page at three widths. Each lane has one new API route, and its `POST` takes every command: create, change and delete. Existing routes stay as they are. The proxy uses exact paths for pages and new routes, so ids go in the query (`/pilot/wines?id=`).

**Protected** in the table names the reason a lane's rules and adapters need the lead's review. Section 4 says which slices that covers.

| Id | Name | Owned paths | Migrations needed | Protected | Can start |
|---|---|---|---|---|---|
| P | Platform | `src/proxy.ts`, `src/lib/pilot/` except L3's folder, `src/lib/security/`, `src/lib/supabase/`, `src/lib/api-route-inventory/`, `src/lib/observability/`, `src/app/api/pilot/workspaces/`, `src/domains/personas/`, `src/app/pilot/{layout.tsx,page.tsx,pilot-client.tsx,workspace-navigation.tsx,shell,home,start,age}`, `src/app/api/pilot/age/`, `src/test/contracts/` except S's files, `src/test/fixtures/`, API ledgers in `docs/`, `docs/agent/`, `AGENTS.md`, `NOTICE.md`, `package.json`, the lockfile, `next.config.ts`, `playwright.config.ts`, shared helpers in `e2e/`, CI, `scripts/` except S's files | none | yes | Wave 0 |
| S | Schema | `supabase/`, `scripts/db/`, `scripts/{check-migration-manifest,check-down-migrations,build-schema-snapshot}*`, the manifest file (`docs/plans/2026-08-24-visual-wine-platform-spec-list.md`), `src/types/database.ts`, `docs/runbooks/`, `src/test/contracts/*-migration.test.ts`, `src/test/contracts/schema-*.test.ts` | writes all | yes | Wave 0 |
| L1 | People | set `people`; `src/app/login/`, `src/lib/auth/` | `member_accounts`, `member_profiles`, `member_profile_commands`, `member_follows` | yes | Wave 0 |
| L2 | Safety | set `safety` | `member_safety`, `member_reports`, `member_moderation`, `member_safety_reads` | yes | Wave 0 |
| L3 | Media | set `media`; `src/lib/pilot/photo/`, the photo clean-up that L7 uses too | `member_media`, `member_reads` | yes | Wave 0 |
| L4 | Wines | set `wines` | `wine_pages` | no | Wave 1 |
| L5 | Storage | set `storage` | `storage_maps` | yes (stock) | Wave 1 |
| L6 | Bottles | set `bottles`; set `collection`; `src/adapters/pilot/collection-*` | `personal_bottle_history` | yes (stock) | Wave 1 |
| L7 | Label scan | set `label` | `wine_pages` | no | Wave 1 |
| L8 | Reviews | set `reviews` | `wine_reviews` | no | Wave 1 |
| L9 | Feed | set `feed` | `posts`, `comments_reactions` | yes (audience) | Wave 1 |
| L10 | Inbox | set `inbox` | `conversations` | yes (private messages) | Wave 1 |
| L11 | Producers | set `producers` | `producer_pages` | yes (acting for a page) | Wave 1 |
| L12 | Clubs | set `clubs` | `clubs`, `club_events` | yes (membership) | Wave 1 |
| L13 | Market | set `market` | `market_listings` | yes | Wave 1 |
| L14 | Learn | set `learn` | `lessons` | no | Wave 1 |
| L15 | Story | set `story` | `wine_watches` | no | Wave 1 |

No lane owns `src/domains/custody/`, `src/domains/wine-knowledge/` or the restaurant screens, including `src/app/pilot/discovery/` and its API. They are frozen.

### P. Platform

- **What a person can do:** move between Home, Cellar, Discover, Inbox and Me on a phone. Restaurant tabs do not change.
- **Data and access rules:** the proxy denies any unlisted path. P registers every page and route once, with stubs that answer 503. Lanes replace their own stubs.
- **Screens and routes:** consumer navigation and home; signed-out shell with Discover, Producers, Clubs and Learn. **Where each lane lives:** Home: Feed and Story. Cellar: Bottles, Storage, Label. Discover: Wines, Reviews, Producers, Clubs, Market, Learn. Inbox: Inbox. Me: People, Safety.
- **Edge cases:** a person with a business and a personal workspace; one with neither; signed out; offline.
- **Acceptance checks:** `route-policy` tests; `pnpm verify:api-contract`; the action map test; restaurant navigation screenshots unchanged.
- **PR slices:**
  1. Update `AGENTS.md`: product scope, path sets, schema rule.
  2. Stub routes, route policy, API inventory and reconciliation, action-map exclusions, all lanes at once.
  3. Stub pages, workspace paths, `entry.ts` per lane, navigation that reads it.
  4. `wine-panel.tsx` and `person-panel.tsx` stubs per lane, in fixed lists the wine and person pages render. Typed stubs of the shared parts: report, block and follow buttons, photo and photo picker. Their lanes replace them.
  5. Age check. `/pilot/age` asks and `/api/pilot/age` answers with a signed cookie; both, and the join page and its route, work without one. One server helper makes every `public_*` call. It first needs a verified signed-in user who has confirmed age, or a valid cookie. The proxy can't do this, because it does not verify sessions, so a made-up session cookie must not count. The local start script makes the signing secret.
  6. Development-only fake switch, `TERROIR_PILOT_FAKES=on`. The local wrapper refuses unknown variables, so add this exact one to `candidate-env.sh` and `candidate-target.mjs`. It is refused in CI and ignored by production builds.
  7. Register the five `e2e` files with one small real check each, in `browser-run.mjs`, `playwright.config.ts`, the CI lint list and their contract tests. Add one guarded two-person helper; specs still can't open a browser themselves.
  8. The workspaces answer says whether the account carries the member mark. A marked account that has not finished joining goes to `/pilot/people/join`. An unmarked account still goes to `/pilot/setup`, and those tests do not change.
  9. Consumer home. The age page sends a visitor with no page to return to `/pilot`, so the signed-out home must give them a public place to open.
  10. Invented data runner that loads each lane's `demo.ts`. `pnpm demo:consumer` signs four invented members in to the running local app and sends it the commands of every `src/domains/pilot/<set>/demo.ts`, so they pass the same checks as a person's. `src/lib/pilot/demo.ts` holds the members and the shape of a step. While a lane's route takes no commands, its steps are left out, and so are those that use them. In the local database the command also switches every kind of content on and makes one member a moderator. The app itself never loads one. Thirteen lanes have a file: everything in it is invented but countries, regions and grapes. It needs no wine list of a restaurant, which `pnpm demo:restaurant` makes. Photos are not in it yet: the route takes a form, and the command sends JSON.
  11. Check that every connected consumer write has its row in the action map (section 5, rule 13). Done with slice 2, in `agent-action-map.test.ts`. It fails when a write route has no row, or when a route's "not connected" or "reads" line is no longer true. What a row says about its write, a person checks.
  12. Give live tests members. `createPilotMembers` in the shared fixture makes three accounts the way `open_member_signup` asks, signed up and not joined. `join` joins one through the real `join_terroir`, so no lane's test needs People's adapter for it. What joining writes can't be deleted, so the clean-up then answers `retained`, as after a committed receipt. Join only where a journey needs it. In a browser test, `unfinished` in `e2e/two-people.ts` is signed in and has not finished joining, and `e2e/newcomer.ts` makes members on the join page.
- **Out of scope:** feature logic; a second workflow; hosting.

### S. Schema

- **What a person can do:** nothing directly.
- **Data and access rules:** section 2.
- **Screens and routes:** none.
- **Edge cases:** a down file refuses when rows exist; a replay returns the first answer; two people act at once.
- **Acceptance checks:** all database commands in item 13; each migration has an access matrix test for owner, member, blocked, suspended, moderator, signed-out.
- **PR slices:** 1. The snapshot test. The types pin already covers both processors. 2. Manifest: mark old rows superseded in their text only; the check still needs each row and file name. New tests go in `src/test/contracts/schema-*.test.ts`, because CI refuses unlisted tests under `scripts/`. 3 onward: one migration per PR, in table order. If hand-written lines pass 500, move the functions to the next number.
- **Out of scope:** editing landed migrations; screens.

### L1. People

- **What a person can do:** sign up, confirm age, pick a handle, set who sees their profile, read and withdraw consent.
- **Data and access rules:** sign-up is unreachable today: the proxy denies the login form's action and no API exists. Add a same-origin join command with attempt limits. The server creates the account and sets the member mark where the person can't edit it. S proves the mark is there before the sign-up trigger reads it. Anything shared must keep direct public sign-up off, because an unmarked account still counts as a restaurant account. Joining takes the account lock, then the grant lock, before it writes, as 0164 and 0182 require. **Age gate:** self-declared. Store the confirmation, rule version and country, never the birth date. Until the owner sets a table by country, the rule is 21 everywhere. Without it: no posting, chat, clubs or market. Signed-out visitors see one age screen before any wine content; the answer is a signed cookie that expires, checked on the server (P slice 5). **Privacy defaults:** a profile starts visible to followers only. Collection, storage and bottle history are always private. Email and location are never shown.
- **Screens and routes:** `/pilot/people/join`, `/pilot/people/me`, `/pilot/people?id=`; `/api/pilot/people`.
- **Edge cases:** a restaurant user joins; handle taken or reserved; email already used (same neutral answer, and nobody is signed in by joining; they sign in next); join interrupted; a deleted account shows "Former member".
- **Acceptance checks:** a new account has one actor, one personal tenant and no restaurant; two joins at once still give one of each; a member can't create a restaurant; a write without an age answer is refused; a new profile is followers only.
- **PR slices:** 1. Port, fake, rules. 2. Join screen. 3. Profile and privacy screen. 4. Join adapter. 5. Profile adapter. 6. Link from login. 7. Find people by handle; followers and following. 8. Withdraw consent, export my data, delete my account, each with its effect on other lanes' content tested.
- **Out of scope:** social login; identity documents; email.

### L2. Safety

- **What a person can do:** block, mute, report anything, and see the outcome. Moderators hide, restore, warn and suspend.
- **Data and access rules:** **this exists before anyone can post or chat.** Every content write calls `assert_can_act` (joined, age confirmed, not suspended, under the rate limit). Every read calls `can_see`; every message or invite calls `can_contact`. A block works both ways and is not announced. It also holds when the blocked person acts for a producer page or runs a club or event: they can't read the blocker's messages or RSVP, or contact them as the page. Nobody moderates a report about themselves, their page or their club. Moderation actions are append-only and carry a reason. Moderators are granted by a local script, never in the app.
- **Screens and routes:** `/pilot/safety` (my blocks and reports), `/pilot/safety/desk`; shared `report-button.tsx` and `block-button.tsx`.
- **Edge cases:** a block inside a shared club or chat; content deleted after a report; a reported moderator; mass reports; a suspended person can still read, export and leave.
- **Acceptance checks:** the block matrix reads its content kinds from `surface_switches`, so a new kind without a matrix row fails the test.
- **PR slices:** 1. Port, fake, rules. 2. Block and report buttons. 3. My blocks and reports. 4. Desk list. 5. Desk actions. 6. Adapter.
- **Out of scope:** paid or automatic moderation; legal reporting duties.

### L3. Media

- **What a person can do:** add photos to posts, racks, clubs and producer pages.
- **Data and access rules:** pages may load same-origin images only. So `GET /api/pilot/media?id=` serves the bytes after an access check. Uploads are re-encoded with `sharp` (already installed), which removes location data. Limit 10 MB. The uploader states their rights. Only the owner of a photo can attach it, so seeing one never lets a person repost it by id. Answers carry `no-store` and same-origin resource headers; the site-wide page policy stays the only one.
- **Screens and routes:** shared `photo-picker.tsx` and `photo.tsx`; `/api/pilot/media`.
- **Edge cases:** a renamed non-image; huge pixel sizes; HEIC (refused with a clear message, the installed `sharp` can't read it); retry after a lost answer; a photo whose post was hidden.
- **Acceptance checks:** a stored file has no EXIF; a blocked person gets the same 404 as a missing id; a stranger can't read a rack or chat photo, or attach someone else's.
- **PR slices:** 1. Port, fake, checks. 2. Re-encode. 3. Picker. 4. Serve route. 5. Adapter.
- **Out of scope:** video; public image links; paid vision.

### L4. Wines

- **What a person can do:** find a wine despite typos, open one page for it, choose a vintage, browse by region, grape, style and era from old to new, link their own bottle, and add a wine that is missing.
- **Data and access rules:** anyone can read, signed out included. Search reads our pages first, then the X-Wines and LWIN catalogs. Every fact shows source, confidence and licence. A new page by a member is marked "not checked yet". Bottles and stock show only to people who already have access.
- **Screens and routes:** `/pilot/wines` (find and browse), `/pilot/wines?id=`; `/api/pilot/wines`. Restaurant discovery is not touched. The page hosts the other lanes' `wine-panel.tsx`.
- **Edge cases:** same name, different producer; no vintage; two pages for one wine; an empty catalog on a fresh VM; restaurant discovery unchanged.
- **Acceptance checks:** misspelled queries find the right wine in an invented test set; a merged page redirects; a private link never appears to another account.
- **PR slices:** 1. Port, fake. 2. Page frame and facts. 3. Vintage picker. 4. Search and browse filters. 5. Link my bottle. 6. Add a missing wine. 7. Adapter. 8. Suggest and review a merge.
- **Out of scope:** new data imports; price feeds; drinking-window predictions.

### L5. Storage

- **What a person can do:** photograph a rack, fridge or cellar, lay a slot grid over the photo, put bottles in slots, and find one: the slot lights up.
- **Data and access rules:** owner only. A storage unit belongs to one place in the collection. One bottle per slot and one slot per bottle. The stock ledger's place stays the truth. If a bottle moves, is opened, finished or retired elsewhere, a database trigger empties its slot in the same transaction. Place commands lock the bottle first, then the slot. Suggested slots are marked as estimates until confirmed.
- **Screens and routes:** `/pilot/storage`, `/pilot/storage/unit?id=`; `/api/pilot/storage`.
- **Edge cases:** double-deep and diamond racks; loose bottles; a retaken photo; resizing a full grid; two phones, one slot; keyboard use.
- **Acceptance checks:** two placements at once give one winner; moving, opening, writing off and retiring a bottle each clear the slot; one bottle never holds two slots; the slot is findable by text as well as colour.
- **PR slices:** 1. Port, fake, grid rules. 2. Unit and photo. 3. Grid editor. 4. Place and remove. 5. Find. 6. Adapter. 7. Corner fitting for angled photos. 8. Fitted rack model as a CSS view. 9. Suggest a grid and filled slots from the photo: an adapter with a local fake, and every suggestion needs a tap to confirm. 10. Start a label scan from an empty slot. 11. 3D capture viewer, only after a P dependency PR and a page-policy PR.
- **Out of scope:** storage maps for restaurants (needs its own access rules, after this plan); paid vision; live camera (blocked by policy; a file input works); counting stock from a photo.

### L6. Bottles

- **What a person can do:** see where a bottle has been, record opening and finishing it, add what they know of its past, and export it.
- **Data and access rules:** owner only. The current history read needs a venue, so personal bottles need their own. Adding a bottle writes a receipt but no stock event, so history starts from the receipt. The open and pour commands already accept a personal owner, if the personal grant allows service; `join_terroir` sets that. Claims about the past ("bought at auction, 2019") are append-only, with source and confidence, and look different from recorded events.
- **Screens and routes:** `/pilot/bottles?id=`, existing `/pilot/collection`; `/api/pilot/bottles`.
- **Edge cases:** equal times; undone events; no slot; a corrected claim; a large collection.
- **Acceptance checks:** order is stable to the microsecond; another account gets 404; existing collection tests pass unchanged.
- **PR slices:** 1. Port, fake, merge rules. 2. Timeline screen. 3. Open and finish. 4. Past claims. 5. Adapter. 6. Export. 7. Start a label scan from Cellar.
- **Out of scope:** changing ledger commands; passing a bottle's history to a new owner.

### L7. Label scan

- **What a person can do:** take a photo of a label or barcode and get a short list of likely wines, then pick one or type instead.
- **Data and access rules:** the photo is private and not kept unless saved. Matching is catalog first; the language model is an adapter with a local fake. A match is never chosen silently.
- **Screens and routes:** `/pilot/label`; `/api/pilot/label`. Returns a wine page id to whichever screen asked.
- **Edge cases:** blur; two labels; a barcode reused across vintages; no browser barcode support; nothing found.
- **Acceptance checks:** an invented label set reports true hit and miss counts; no result shows without a confidence word; an unsaved photo leaves nothing behind.
- **PR slices:** 1. Port, fake reader. 2. Capture and typed entry. 3. Match list. 4. Barcode from a still photo. 5. Adapter to wine search. 6. A shared "scan a label" button, which L5 and L6 place.
- **Out of scope:** live model calls; reading a whole shelf.

### L8. Reviews

- **What a person can do:** rate a wine, write a note, edit it, and read what people and sources have said over time.
- **Data and access rules:** one current review per person per vintage; old versions are kept. Scale is half stars, one to five. Member averages show only from five reviews, with the count. Outside ratings are shown apart, on their own scale, with licence.
- **Screens and routes:** a panel on the wine page and on the person page; `/api/pilot/reviews`.
- **Edge cases:** a review with no vintage; a producer reviewing their own wine (labelled, not counted); a hidden review leaves the average; a merged page with two reviews by one person.
- **Acceptance checks:** average and count match a hand calculation; four reviews show no average; hidden and producer reviews don't count; blocked authors are not shown.
- **PR slices:** 1. Port, fake, sums. 2. Write and edit. 3. Panel. 4. Statements over time. 5. Adapter.
- **Out of scope:** importing critics; ranking algorithms.

### L9. Feed

- **What a person can do:** post a wine journey with text, photos and wines; comment; like; follow people and wines; browse new and old wines.
- **Data and access rules:** the first post asks who can see it: everyone, members, followers or only me. Nothing is preselected. Signed-out visitors see "everyone" posts only. Newest first, with no hidden ranking. Delete removes text and photos and leaves a marker so replies make sense.
- **Screens and routes:** `/pilot/feed`, `/pilot/feed/post?id=`; `/api/pilot/feed`; shared `follow-button.tsx`.
- **Edge cases:** a narrower audience after comments; blocked people in one thread; double taps; a wine merged after posting.
- **Acceptance checks:** the audience matrix passes for every level; a double like counts once; nothing is preselected in the composer; a deleted post leaves no text or photo in any answer.
- **PR slices:** 1. Port, fake, audience rules. 2. Composer. 3. Feed list. 4. Post page. 5. Follow. 6. Post adapter. 7. Comments. 8. Likes. 9. Comment adapter. 10. Wine panel.
- **Out of scope:** reposts; hashtags; algorithmic ranking.

### L10. Inbox

- **What a person can do:** message a person, a club or a producer; share a wine; accept or refuse requests; see notices.
- **Data and access rules:** messages from people you don't follow arrive as requests, with no photos and no read marks. Only members read a conversation. Moderators see a message only if it was reported. Browser sockets are blocked and scripts can't read the session cookie. So chat starts with same-origin polling that slows when idle.
- **Screens and routes:** `/pilot/inbox`, `/pilot/inbox/chat?id=`; `/api/pilot/inbox`.
- **Edge cases:** a block mid-chat; sending offline; a repeated send; leaving a group; a suspended member; a hidden tab.
- **Acceptance checks:** two browsers see a message within ten seconds; no message is lost or doubled after a dropped connection; a person removed from a club can't read its room.
- **PR slices:** 1. Port, fake. 2. List and requests. 3. Conversation. 4. Send and recover. 5. Adapter. 6. Group and club rooms. 7. Notices.
- **Not there yet:** sharing a wine in a message (the API takes one, the form has no way to pick it), and a screen to report what somebody wrote before a block took the chat away (the API lists those messages, no screen does).
- **Out of scope:** open chat rooms per wine (posts and comments on the wine page do this); push, mail, calls, encryption claims. Realtime needs its own protected P PR.

### L11. Producers

- **What a person can do:** follow a producer, message them, and read announcements. A producer can claim a page and post as it.
- **Data and access rules:** **a producer acts through a page, not an account.** The page has members with a role: manager or writer. The signed-in person is always recorded as the actor. Readers see the page name and "posted by a team member"; the team sees who. This is not a new tenant kind. A claim stays "unverified" until a moderator accepts it, and in local builds the badge says "test".
- **Screens and routes:** `/pilot/producers` (directory and search), `/pilot/producers?id=`, `/pilot/producers/manage?id=`; `/api/pilot/producers`.
- **Edge cases:** two claims on one page; the last manager leaves; a suspended member; an unclaimed page.
- **Acceptance checks:** a removed member can't post on the next request; every page action has an actor; no public answer names the team member.
- **PR slices:** 1. Port, fake, roles. 2. Directory and public page. 3. Claim. 4. Team. 5. Adapter. 6. Announcements. 7. Messages to a page.
- **Out of scope:** real verification; paid placement; follower exports.

### L12. Clubs

- **What a person can do:** start or join a club, plan a tasting, RSVP, list the wines, and compare notes.
- **Data and access rules:** clubs are public, request-to-join or private. Organisers manage members. The exact address shows only to accepted guests. Notes can stay hidden until the organiser reveals the wines.
- **Screens and routes:** `/pilot/clubs`, `/pilot/clubs/club?id=`, `/pilot/clubs/event?id=`; `/api/pilot/clubs`, and `/api/pilot/clubs/events` for tastings.
- **Edge cases:** the last seat taken twice; time zones; a cancelled event; a blocked person in the club; the organiser leaves.
- **Acceptance checks:** capacity holds under parallel RSVPs; a blind tasting leaks no wine name through the API; a removed or blocked guest can't read the address or guest list on the next request.
- **PR slices:** 1. Port, fake. 2. Club page. 3. Members and invites. 4. Club adapter. 5. Event page. 6. RSVP and waitlist. 7. Tasting notes and reveal. 8. Event adapter.
- **Out of scope:** tickets, payment, calendar sync.

### L13. Market

- **What a person can do:** list a bottle, make an enquiry or offer, and agree to finish the sale outside Terroir.
- **Data and access rules:** signed-in, age-confirmed members only. The seller handles the sale. A price is the seller's words with a currency, not a market value. Listing a bottle does not touch stock. A seller may choose to show parts of a bottle's history, item by item. The listing keeps a fixed copy of those parts and never opens the private history.
- **Screens and routes:** `/pilot/market`, `/pilot/market/listing?id=`; `/api/pilot/market`.
- **Edge cases:** the bottle was opened after listing; two offers accepted at once; a block during an offer; an expired listing; unknown provenance.
- **Acceptance checks:** no route, column or word implies Terroir takes payment or ships; one accepted offer closes the others; opening the bottle flags the listing and stops new offers.
- **PR slices:** 1. Port, fake, states. 2. Create a listing. 3. Browse. 4. Enquiry. 5. Offer. 6. Handoff. 7. Adapter. 8. Shared history.
- **Out of scope:** payments, shipping, tax, fees, price advice.

### L14. Learn

- **What a person can do:** read short lessons, see them on related wine pages, and mark them done.
- **Data and access rules:** published lessons are public. Each has an author, sources and a version. Moderators and accepted producers write; producer lessons are labelled. Progress is private.
- **Screens and routes:** `/pilot/learn`, `/pilot/learn/lesson?id=`; `/api/pilot/learn`.
- **Edge cases:** a lesson changed after completion; signed-out progress; a removed source.
- **Acceptance checks:** no lesson publishes without a source; keyboard and screen reader pass.
- **PR slices:** 1. Port, fake. 2. Reader. 3. Progress. 4. Adapter. 5. Wine panel. 6. Write and publish a lesson. 7. Three invented lessons.
- **Out of scope:** courses for sale, certificates, health advice.

### L15. Story

- **What a person can do:** watch a wine, open its story over time, and see what changed since the last visit: new statements, reviews, posts, tastings and lessons, for new and old vintages.
- **Data and access rules:** reads only; each entry keeps the audience of the item it came from. A bottle's private history never appears here. Every entry shows its date, source and kind. Unknown dates are shown as unknown.
- **Screens and routes:** `/pilot/story` (my watched wines), a panel on the wine page; `/api/pilot/story`.
- **Edge cases:** a merged page; a hidden post; a vintage with no entries; a watch on a wine with thousands of entries; blocked authors.
- **Acceptance checks:** a stranger's private post never appears; "new" clears once read; paging loses and repeats nothing.
- **PR slices:** 1. Port, fake, order rules. 2. Story panel. 3. Watch button. 4. Watched list with what is new. 5. Adapter.
- **Out of scope:** alerts by mail or push; price charts; predictions.

## 4. Waves

One coordinator and up to 17 builder threads: P, S and L1 to L15, each on its own cloud machine. Only the first wave is narrow, because every lane needs the skeleton. After that a lane starts its next slice as soon as what it needs is on `main`; it does not wait for the rest of a wave.

Each lane has at most one open pull request. At most three protected pull requests wait for review at once; a lane that would be the fourth works on its next ordinary slice.

| Wave | Runs at once | Builder threads | Done when |
|---|---|---|---|
| 0 | P slices 1 to 8; S slices 1 and 2, then the ten migrations from `member_accounts` to `member_safety_reads`; L1, L2 and L3 ports | 5 | Stubs are on `main`; the three ports are merged; a thread's machine can build a database and run the CI checks |
| 1 | Every lane builds its port, rules, fake and screens. S lands `wine_pages` to `comments_reactions`. L1 to L6 and L9 connect real data as tables land | 17 | Join, block and report work live; the block matrix is green; the wine page and one rack work live |
| 2 | S lands `conversations` to `wine_watches`. L8 and L10 to L15 connect real data | up to 17 | Chat, producers, clubs, market, story and lessons pass the block matrix |
| 3 | Fitted rack, slot suggestions, 3D viewer, consumer home, invented data, accessibility and full journeys | 6 to 8 | The definition of done passes on a fresh clone |

**L4 to L15 start early.** They need not wait for the end of Wave 0. Until `member_safety_reads` is on `main`, these rules hold for them:

- They may write `port.ts`, `fake.ts`, port tests, domain rules, screens against the fake and demo data. They may not write a migration outside S's queue, a real adapter, a connected route, or anything to a database. A lane asks S for its tables by handing over its port.
- A lane's first pull request is its port alone, small, with its fake and tests. The ports that other lanes read from go first. The coordinator keeps the order, because the limit of three protected pull requests is for all lanes together.
- Screens can use P's switch for the fakes, which is on `main`. A lane lands its ordinary screens itself. Market, the join, moderation desk and producer team screens, and `src/app/pilot/collection/` stay protected.
- If a new thread can't install, run tests or run the gates on its machine, that lane stops and tells the owner. The full check of a fresh machine with the database still comes after `member_safety_reads`.
- No usage credits and no paid services. When the plan's usage limit is reached, open pull requests are finished first: S, P, L1, L2, L3, then the rest.

Any lane may build in Wave 1, but no write adapter for shared content merges until L2's adapter is on `main`. The database enforces this too: content commands call the safety helpers.

### How a cloud thread works

1. Read `AGENTS.md`, `DESIGN.md` and your lane here. Work only in your lane's paths. P also writes the stubs, panels, `entry.ts` files and `e2e` files that its slices name, in every lane's folders. Branch `cloud/<lane>-<slice>`.
2. Use a workflow inside a slice: map the code, write the slice, then have separate agents try to break it (rules, access, phone layout). Agents that only read may run in parallel. One agent edits a file at a time, and one heavy command runs at a time on a machine.
3. One slice, one pull request, under about 500 hand-written lines. Report generated lines separately.
4. Open the pull request ready for review, because cloud threads cannot change a draft to ready. Do that only once your checks pass. No tool or model names in commits or the pull request text.
5. **Ordinary** means only the fake, screens, styles, display helpers, their tests and docs inside your own lane. A fake that is too long for one file is `fake.ts` with parts beside it, named `fake-<name>.ts` in lower-case letters and digits, with single hyphens between words. A `*.test-helper.ts` in `src/domains/pilot/` is protected. Screens show people's text as text, never as HTML. When an agent that did not write it finds no open problem and CI is green, land it yourself with `node scripts/local/land-slice.mjs`. It needs a branch named `cloud/<lane>-<slice>`, refuses other lanes' files and the protected paths it can tell by name, then runs `land`. A pass is not proof that a change is ordinary. `entry.ts` is ordinary once P has added it. Tests of rules are protected. `pilot-fakes.test.ts` fails when the app uses a fake outside a route's development switch.
6. **Protected** means every `port.ts` (it is a schema request), every other file under `src/domains/pilot/` (these are the rules) except the fake and its tests, and anything touching sign-in, permissions, stock, listing prices or offers, `supabase/`, `src/adapters/`, `src/app/api/`, `src/proxy.ts`, `src/lib/`, dependencies, gates or CI, the join, moderation desk and producer team screens, `src/app/pilot/collection/`, and all of P, S and Market. Never land these. Say "ready for review" in your thread with the full commit id, the commands you ran and their results. The local lead merges nothing protected before that line, reviews with a second model, re-runs the live database tests and lands.
7. After a second failed review, close the pull request and cut a smaller slice.
8. If you are blocked, say what you need in one line, then take the next slice in your lane that does not need it.
9. Browser tests need the machine's own browser under the name that this repository's Playwright looks for. Link it once: `mkdir -p ~/.cache/ms-playwright && ln -s /opt/pw-browsers/ffmpeg-1011 ~/.cache/ms-playwright/ && ln -s /opt/pw-browsers/chromium_headless_shell-1243 ~/.cache/ms-playwright/chromium_headless_shell-1217`. Never add a browser download to the repository's scripts.

## 5. Shared-file rules

1. **Paths are registered once.** P's skeleton adds every page, route, workspace path, inventory row and reconciliation row in one go. Lanes keep the stub's `export async function GET` and `POST`, so the generated inventory does not change.
2. **Navigation reads lanes.** Each lane owns `src/app/pilot/<set>/entry.ts` with a label and `ready: false`. The lane flips its own flag. Reviews and Media have no page, so they have no entry: they show inside other lanes' pages.
3. **Panels, not edits.** To appear on a wine or person page, a lane fills its own `wine-panel.tsx` or `person-panel.tsx`. It never edits the host page.
4. **A new route after the skeleton is a request to P.** Generated files are regenerated, never merged by hand.
5. **Do not touch `docs/feature-ledger.json` or `docs/product-contract-conformance.json`.** The checks fix the ledger at 269 old requirements.
6. **Lanes import only another lane's `port.ts` or shared component,** and `src/lib/pilot/`. Never its adapter or tables.
7. **Security headers belong to P.** Camera, sockets, outside images and WebAssembly are all blocked today. Each opening is its own protected PR with a reason.
8. **A dependency is its own PR, by P,** with the licence in `NOTICE.md`.
9. **Styles stay in a lane's CSS module,** with `DESIGN.md` tokens. `globals.css` and `shell.css` are frozen.
10. **Live database tests:** a test under `src/` that needs the database skips when there is none. It never imports the mandatory guard, because CI refuses any such file that P has not listed. Access rules are tested by S in `supabase/tests/`.
11. **The coordinator keeps the schema queue:** who lands now, and which port S drafts next.
12. **Age and signed-out reads.** `src/lib/pilot/public-read.ts` has one helper for each kind of view. A route looks at which view is asked for, then calls that helper before anything else.
    - *Signed-out people may read it:* `openConsumerReader(request)`. Where the lane has a signed-in function for that view, a joined member is answered from it, because it knows about blocks. Everyone else, an account that is turned off included, is answered from its `public_*` function.
    - *Only signed-in people may read it:* `openAccountReader()`. It never asks for an age, so a person's own lists always open. For a view that only members may read, such as Market or finding people, the lane's own function refuses first with PEOPLE_NOT_JOINED or PEOPLE_AGE_NEEDED. A route whose views are all for signed-in people, and whose port adapter runs its reads and its commands, may open the session itself: `pinSession()` once, then a `createStatelessAuthClient()` for this request, with ``.setHeader("Authorization", `Bearer ${accessToken}`)`` on every call. When `pinSession()` gives no user, it answers 401 only if the session has `ended`, and otherwise 503 with `noteFailure`. A refusal in the lane's table keeps its own status, and words about saving are never shown for a read. Any other fault is a 503 with `noteFailure`.
    - *By id, and it may be the person's own,* such as a photo or a profile: `readOwnFirst(request, own, everyone)`. It asks the lane's signed-in function first, because a person's own things need no age answer.

    Read `readPublic` off the reader each time, as in `reader.readPublic("public_…")`. A contract test refuses the name anywhere else, and refuses a People or Media adapter that hands the server's database client to another file.

    Before the age answer a visitor gets a 403 with code `age_needed`. A page's main read passes the code and its router to `askForAge` from `src/lib/pilot/age-visit.ts`; a panel shows nothing. A member whose account holds no current answer gets PEOPLE_AGE_NEEDED instead, even where the browser holds a visitor's yes, and the page links to `/pilot/people/me`. Wine content comes only from the API, never from the page file or its metadata.
13. **Connecting a route.** The pull request that connects a lane's `GET` or `POST` also changes that route's line in `src/test/contracts/agent-action-map.data.ts` and regenerates `docs/agent/action-map.md`. These are the only two of P's files a lane changes. A `GET` that works: change the line to "reads". A `POST` that works: delete the line and add one row for it, which names every command and everything it writes. A `POST` that only reads gets a row too, whose note begins "Read in effect". A test fails while a line is untrue or a row is missing.

## 6. Risks and what you would cut first

| Risk | Answer |
|---|---|
| S becomes the queue for everyone | Ports come first, fakes keep lanes busy, two drafters work ahead, order can swap |
| Fakes and real tables drift apart | One port test suite runs against both |
| Live database tests do not run in CI | The local lead runs them for each protected PR and pastes the result |
| Review can't keep up | Ordinary slices land themselves after CI; three protected at a time; pause lanes before lowering the bar |
| A new table skips blocking | The matrix test fails on any content kind it does not know |
| Personal data in a public repo | Invented data only |
| Restaurant work breaks | Restaurant paths are frozen; affected tests run on every PR, all tests at each wave's end |
| The sign-up change breaks restaurants | Unmarked accounts behave exactly as today; S tests both kinds before `member_accounts` lands |

**Cut in this order:** 3D capture viewer; slot suggestions; fitted rack model; Learn; offers (keep enquiries); blind tastings; group chat rooms; barcode reading. **Never cut:** People, Safety, Media checks, the wine page link, or the restaurant tests.

## 7. Needs the owner

None of these stops local work. Each has a safe default until decided.

1. **Legal age by country,** and whether a self-declared check is enough. Default: 21, self-declared.
2. **Retention and deletion rules** for posts, messages, reports and consent. Default: nothing real is stored.
3. **Terms, privacy notice and community rules.** Default: "test build" text.
4. **Who moderates** when real people arrive, and how fast. Default: a local test moderator.
5. **How a producer is really verified.** Default: a "test" badge.
6. **Whether alcohol listings are allowed at all, and where.** Default: no money and no public listings.
7. **Which outside ratings and images may be shown.** Default: only sources whose licence is already recorded.
8. **Hosting, mail, push, paid moderation, paid vision and the live model.** Default: off, behind adapters.
9. **When real people may use it.** Default: never without a separate go-ahead.
