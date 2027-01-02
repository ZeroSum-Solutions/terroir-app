// Guarded SQL regression suite runner (forward, rollback, concurrency, inventory). Every file under
// `supabase/tests/` has one category (fail closed). Every forward suite runs inside a transaction
// this runner opens and rolls back; a suite file with its own transaction control is refused.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { confirmCluster, stackReaders } from "../local/live-stack.mjs";
import { clusterGuardSql } from "../local/live-verification.mjs";
import { PGTAP_PRELUDE, parseTap } from "../local/verify-phase.mjs";
import { acquireStackLock } from "./lock.mjs";
import { forwardMigrations } from "./migrations.mjs";
import { preflightForwardSuite, roundtripFileProblem } from "./sql-suite-plain.mjs";
import { LEGACY_HISTORY_FLAG, PSQL_TIMEOUT_MS, assertHistoryMatches, assertOwnedStack, candidateStatus, pinnedQuery, redact, requireNetworkId, takeLegacyHistoryFlag } from "./stack.mjs";

export { FORWARD_SUITE_HEADER, plainFileProblem, preflightForwardSuite, sqlStatements } from "./sql-suite-plain.mjs";

/**
 * The member migrations. Each builds on the ones before it, so a round trip takes all later ones back first, newest first.
 * Their down files refuse while there are members, and what joining writes can't be deleted, so a round trip on a stack
 * that people have joined on first empties it of them and their photo files. The ROLLBACK brings everything back.
 */
const MEMBER_MIGRATIONS = [
  "0198_member_accounts",
  "0199_member_profiles",
  "0200_member_profile_commands",
  "0201_member_safety",
  "0202_member_follows",
  "0203_member_reports",
  "0204_member_moderation",
  "0205_member_media",
  "0206_member_reads",
  "0207_member_safety_reads",
  "0208_wine_pages",
  "0209_wine_page_links",
  "0210_storage_maps",
  "0211_storage_reads",
  "0212_personal_bottle_history",
  "0213_posts",
  "0214_comments_reactions",
  "0215_find_wines",
  "0216_conversations",
  "0217_lessons",
  "0218_wine_watches",
  "0219_market_listings",
  "0220_producer_pages",
  "0222_wine_reviews",
  "0223_xwines_search",
  "0224_xwines_entry",
  "0225_scope_check_plans",
  "0226_personal_bottles_of_wine",
  "0227_personal_bottle_out",
  "0228_personal_wine_year",
  "0229_notices",
  "0230_personal_bottles_gone",
  "0231_post_wines",
  "0232_producer_posts",
  "0233_market_follow_ups",
  "0234_story_sources",
  "0235_clubs",
  "0236_club_events",
  "0237_bottle_claims",
  "0238_member_check_plans",
  "0239_wine_merges",
  "0240_member_records",
  "0241_unsigned_items",
  "0242_person_posts",
  "0243_producer_lessons",
  "0244_story_tastings",
  "0245_listing_history",
  "0246_page_chats",
  "0247_club_rooms",
  "0248_producer_follows",
];
/** Down files of member migrations that build on the stock functions of 0197, and of 0237, which replaces one of theirs; the last one first. */
const STOCK_AFTER_0197 = ["supabase/migrations/down/0237_bottle_claims.down.sql", "supabase/migrations/down/0228_personal_wine_year.down.sql", "supabase/migrations/down/0227_personal_bottle_out.down.sql"];
const NO_MEMBERS = "truncate member_internal.accounts,public.member_profiles,public.notices,public.notice_marks,public.member_blocks,public.member_mutes,public.member_follows,public.content_reports,public.moderation_actions,public.moderator_grants,public.member_media,public.wine_pages,public.wine_page_links,public.storage_units,public.slot_placements,public.slot_events,public.post_items,public.posts,public.comments,public.wine_watches,public.wine_reviews,public.wine_review_versions,public.wine_prices,public.conversations,public.conversation_members,public.messages,public.club_rooms,public.room_marks,public.page_chats,public.closed_apart,public.lessons,public.lesson_versions,public.lesson_progress,public.listings,public.listing_enquiries,public.listing_offers,public.listing_history,public.producer_pages,public.producer_claims,public.producer_decisions,public.producer_places,public.producer_invites,public.producer_history,public.producer_saves,public.producer_follows,public.clubs,public.club_members,public.club_removals,public.club_endings,public.club_events,public.event_rsvps,public.event_wines,public.event_notes,public.bottle_claims,public.wine_merges,public.wine_page_checks,public.collection_year_corrections,member_internal.allowance_uses,member_internal.requests cascade;"
  + "set local storage.allow_delete_query='true';delete from storage.objects where bucket_id='member-media';set local storage.allow_delete_query='false';"
  // The ledger lets nobody delete a row, so its guards are off for the operations that the older schema can't hold, and what they wrote.
  + "set local session_replication_role='replica';create temporary table gone_ops on commit drop as select id from public.stock_operations where kind in ('collection_take_out','collection_year');"
  + "delete from public.stock_postings where movement_id in (select m.id from public.stock_movements m join gone_ops g on g.id=m.operation_id);"
  + "delete from public.physical_stock_events where operation_id in (select id from gone_ops);delete from public.stock_movements where operation_id in (select id from gone_ops);"
  + "delete from public.stock_operations where id in (select id from gone_ops);drop table gone_ops;set local session_replication_role='origin';";

/**
 * What a down file must refuse over, one row at a time, by the name of its migration. The runner sends the real down file with that
 * row there, and wants this error from it. The rows need no members, so foreign keys are off while they are written.
 */
const REFUSALS = {
  "0248_producer_follows": { error: "PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS", rows: {
    "somebody who follows a page": "insert into public.producer_follows(member_id,page_id) values(gen_random_uuid(),gen_random_uuid());",
    "a page's post for its followers": "insert into public.posts(author_member_id,page_id,team_id,audience,text) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'followers','x');",
    "one that was deleted": "insert into public.posts(author_member_id,page_id,team_id,audience,deleted_at) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'followers',now());",
    "a changed post in a team's history": "insert into public.producer_history(team_id,act,by_member,item_id) values(gen_random_uuid(),'post_changed',gen_random_uuid(),gen_random_uuid());",
  } },
  "0247_club_rooms": { error: "CLUB_ROOMS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a message in a club's room": "with r as (insert into public.club_rooms(chat_id,club_id) values(gen_random_uuid(),gen_random_uuid()) returning chat_id) insert into public.messages(chat_id,writer_id,text) select chat_id,gen_random_uuid(),'x' from r;",
    "one that its writer took back": "with r as (insert into public.club_rooms(chat_id,club_id) values(gen_random_uuid(),gen_random_uuid()) returning chat_id) insert into public.messages(chat_id,writer_id,deleted_at) select chat_id,gen_random_uuid(),clock_timestamp() from r;",
  } },
  "0246_page_chats": { error: "PAGE_CHATS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a chat with a page": "insert into public.page_chats(chat_id,page_id,team_id,member_id) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid());",
    "one that the person left": "insert into public.page_chats(chat_id,page_id,team_id,member_id,left_at) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),clock_timestamp());",
  } },
  "0245_listing_history": { error: "LISTING_HISTORY_DOWN_REQUIRES_NO_ROWS", rows: {
    "a line on a listing": "insert into public.listing_history(listing_id,line,entry_id,kind,source,confidence) values(gen_random_uuid(),1,gen_random_uuid(),'gift','memory','sure');",
  } },
  "0235_clubs": { error: "CLUBS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a club": "insert into public.clubs(name,access,changed_by) values('x','public',gen_random_uuid());",
    "a closed club": "insert into public.clubs(name,access,changed_by,closed_at) values('x','public',gen_random_uuid(),clock_timestamp());",
  } },
  "0236_club_events": { error: "CLUB_EVENTS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a tasting": "insert into public.club_events(club_id,title,audience,blind,starts_local,time_zone,minutes,starts_at,ends_at,changed_by) values(gen_random_uuid(),'x','club',false,now()::timestamp,'Europe/Lisbon',60,now(),now()+interval '1 hour',gen_random_uuid());",
    "a cancelled tasting": "insert into public.club_events(club_id,title,audience,blind,starts_local,time_zone,minutes,starts_at,ends_at,changed_by,cancelled_at) values(gen_random_uuid(),'x','club',false,now()::timestamp,'Europe/Lisbon',60,now(),now()+interval '1 hour',gen_random_uuid(),now());",
  } },
  "0243_producer_lessons": { error: "PRODUCER_LESSONS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a page's lesson": "insert into public.lessons(author,page_id,team_id) values('producer',gen_random_uuid(),gen_random_uuid());",
    "a page's lesson that is removed": "insert into public.lessons(author,page_id,team_id,removed_at,removed_by) values('producer',gen_random_uuid(),gen_random_uuid(),clock_timestamp(),gen_random_uuid());",
    "a team's history of one": "insert into public.producer_history(team_id,act,by_member,item_id) values(gen_random_uuid(),'lesson_deleted',gen_random_uuid(),gen_random_uuid());",
  } },
  "0239_wine_merges": { error: "WINE_MERGES_DOWN_REQUIRES_NO_ROWS", rows: {
    "a suggestion": "insert into public.wine_merges(goes_id,stays_id,suggested_by) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid());",
    "a check": "insert into public.wine_page_checks(wine_id,checked_by,dropped) values(gen_random_uuid(),gen_random_uuid(),'{}');",
  } },
  "0237_bottle_claims": { error: "BOTTLE_CLAIMS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a claim": "insert into public.bottle_claims(entry_id,claim_id,bottle_id,owner_tenant_id,actor_id,operation_key,kind,source,confidence) select x,x,x,x,x,x,'gift','memory','sure' from gen_random_uuid() x;",
  } },
  "0233_market_follow_ups": { error: "MARKET_FOLLOW_UPS_DOWN_REQUIRES_NO_ROWS", rows: {
    "an accepted offer on a wine that changed": "insert into public.listing_offers(enquiry_id,listing_id,amount_minor,currency,buyer_terms,seller_terms,state,settled_at,wine_changed) values(gen_random_uuid(),gen_random_uuid(),1,'EUR','x','x','accepted',clock_timestamp(),true);",
  } },
  "0232_producer_posts": { error: "PRODUCER_POSTS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a page's post": "insert into public.posts(author_member_id,page_id,team_id,audience) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'everyone');",
    "a page's post that is deleted": "insert into public.posts(author_member_id,page_id,team_id,audience,deleted_at) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'everyone',clock_timestamp());",
    "a team's history of one": "insert into public.producer_history(team_id,act,by_member,item_id) values(gen_random_uuid(),'post_deleted',gen_random_uuid(),gen_random_uuid());",
  } },
  "0231_post_wines": { error: "POST_WINES_DOWN_REQUIRES_NO_ROWS", rows: {
    "a wine on a post": "insert into public.post_items(post_id,position,wine_id,named_at) values(gen_random_uuid(),1,gen_random_uuid(),clock_timestamp());",
  } },
  "0229_notices": { error: "NOTICES_DOWN_REQUIRES_NO_ROWS", rows: {
    "a notice": "insert into public.notices(to_id,by_id,kind,at) values(gen_random_uuid(),gen_random_uuid(),'followed',clock_timestamp());",
    "a mark": "insert into public.notice_marks(member_id,seen_to) values(gen_random_uuid(),clock_timestamp());",
  } },
  "0217_lessons": { error: "LESSONS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a lesson": "insert into public.lessons default values;",
    "a removed lesson": "insert into public.lessons(removed_at,removed_by) values(clock_timestamp(),gen_random_uuid());",
    "a report of a lesson": "insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)"
      + " values('lesson',gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),true,'spam','x','[]','{}',repeat('0',64));",
    "a decision about a lesson": "insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)"
      + " values('lesson',gen_random_uuid(),1,'hide','spam','x',1,gen_random_uuid(),gen_random_uuid());",
  } },
  "0218_wine_watches": { error: "WINE_WATCHES_DOWN_REQUIRES_NO_ROWS", rows: {
    "a watched wine": "insert into public.wine_watches(member_id,wine_id,seen_until) values(gen_random_uuid(),gen_random_uuid(),clock_timestamp()+interval '1 minute');",
  } },
  "0219_market_listings": { error: "MARKET_LISTINGS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a listing": "insert into public.listings(seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,expires_at) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),750,gen_random_uuid(),clock_timestamp());",
    "a report of a listing": "insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)"
      + " values('listing',gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),false,'spam','x','[]','{}',repeat('0',64));",
    "a report of an enquiry": "insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)"
      + " values('listing_enquiry',gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),false,'spam','x','[]','{}',repeat('0',64));",
    "a decision about a listing": "insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)"
      + " values('listing',gen_random_uuid(),1,'hide','spam','x',1,gen_random_uuid(),gen_random_uuid());",
    "a decision about an enquiry": "insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)"
      + " values('listing_enquiry',gen_random_uuid(),1,'hide','spam','x',1,gen_random_uuid(),gen_random_uuid());",
  } },
  "0220_producer_pages": { error: "PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS", rows: {
    "a producer page": "insert into public.producer_pages(name,country,added_by) values('x','FR',gen_random_uuid());",
    "a report of a producer page": "insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)"
      + " values('producer_page',gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),true,'spam','x','[]','{}',repeat('0',64));",
    "a decision about a producer page": "insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)"
      + " values('producer_page',gen_random_uuid(),1,'hide','spam','x',1,gen_random_uuid(),gen_random_uuid());",
  } },
  "0222_wine_reviews": { error: "WINE_REVIEWS_DOWN_REQUIRES_NO_ROWS", rows: {
    "a review": "insert into public.wine_reviews(member_id,wine_id,audience,half_stars) values(gen_random_uuid(),gen_random_uuid(),'everyone',8);",
    "a price": "insert into public.wine_prices(member_id,wine_id,amount_minor,currency,shop,seen_on) values(gen_random_uuid(),gen_random_uuid(),1,'EUR','x','2026-01-01');",
    "a report of a review": "insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)"
      + " values('wine_review',gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),false,'spam','x','[]','{}',repeat('0',64));",
    "a report of a price": "insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)"
      + " values('wine_price',gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),false,'spam','x','[]','{}',repeat('0',64));",
    "a decision about a review": "insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)"
      + " values('wine_review',gen_random_uuid(),1,'hide','spam','x',1,gen_random_uuid(),gen_random_uuid());",
    "a decision about a price": "insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)"
      + " values('wine_price',gen_random_uuid(),1,'hide','spam','x',1,gen_random_uuid(),gen_random_uuid());",
  } },
};

/** Active forward pgTAP suites run against the full bootstrapped schema (0001..latest). */
export const FORWARD_SQL_SUITES = [
  "supabase/tests/0074_public_api_grants.sql",
  "supabase/tests/0097_canonical_wines_lwin_corroboration.sql",
  "supabase/tests/0097_canonical_wines_trgm_index.sql",
  "supabase/tests/0097_identity_spine_grants.sql",
  "supabase/tests/0098_wine_variants_restrict_safety.sql",
  "supabase/tests/0099_resolve_wine_variants_bulk.sql",
  "supabase/tests/0152_auth_subject.sql",
  "supabase/tests/0152_scope_foundation.sql",
  "supabase/tests/0153_stock_ledger.sql",
  "supabase/tests/0154_physical_stock.sql",
  "supabase/tests/0160_wine_fact_assertions.sql",
  "supabase/tests/0162_physical_conflict_transport.sql",
  "supabase/tests/0176_service_write_offs.sql",
  "supabase/tests/0177_write_off_guards.sql",
  "supabase/tests/0178_batch_setup_and_move.sql",
  "supabase/tests/0179_venue_settings.sql",
  "supabase/tests/0182_actor_follows_account.sql",
  "supabase/tests/0182_disable_actor_with_account.sql",
  "supabase/tests/0184_close_batch_stock_commands.sql",
  "supabase/tests/0186_stock_read_speed.sql",
  "supabase/tests/0187_undo_before_count.sql",
  "supabase/tests/0190_operation_lookup.sql",
  "supabase/tests/0191_count_moved_stock.sql",
  "supabase/tests/0192_receive_account_unit.sql",
  "supabase/tests/0193_correct_before_count.sql",
  "supabase/tests/0194_count_reversed_delivery.sql",
  "supabase/tests/0195_undo_after_other_place.sql",
  "supabase/tests/0196_ask_count_baseline.sql",
  "supabase/tests/0197_correct_counted_delivery.sql",
  ...MEMBER_MIGRATIONS.map((name) => `supabase/tests/${name}.sql`),
  "supabase/tests/0221_cellar_import.sql",
  "supabase/tests/agent_catalog_search.test.sql",
  "supabase/tests/agent_count_proposals.test.sql",
  "supabase/tests/agent_conversation_state.test.sql",
  "supabase/tests/agent_proposals.test.sql",
  "supabase/tests/agent_stock_summary.test.sql",
  "supabase/tests/descriptor_families.test.sql",
  "supabase/tests/identity_merge.test.sql",
  "supabase/tests/member_block_matrix.test.sql",
  "supabase/tests/restaurant_onboarding.test.sql",
  "supabase/tests/shared_runtime_behaviors.sql",
  "supabase/tests/wine_profile_cellar_context.test.sql",
  "supabase/tests/wine_profile_house_profile.test.sql",
  "supabase/tests/wine_profile_reference_profile.test.sql",
];

/**
 * Known-failing legacy guard kept unmodified so the bug stays visible: merge_wines and
 * merge_canonical_wines do not repoint wine_notes.wine_id or wine_reference_notes.canonical_wine_id
 * (0148, ON DELETE CASCADE). Fixing that needs its own reviewed migration PR.
 */
export const KNOWN_FAILING_LEGACY_SUITES = ["supabase/tests/0100_merge_completeness.sql"];

/** Historical: written before 0152 dropped the 0151 scope policies and moved catalog/approval FKs. */
export const HISTORICAL_SQL_SUITES = ["supabase/tests/0151_pilot_scope_identity.sql"];

/** Down-assertion scripts expecting a database positioned immediately after a specific down migration. */
export const ROLLBACK_DOWN_ASSERTIONS = [
  "supabase/tests/0151_pilot_scope_identity_down_assertions.sql", "supabase/tests/0152_scope_foundation_down_assertions.sql",
  "supabase/tests/0153_stock_ledger_down_assertions.sql", "supabase/tests/0154_physical_stock_down_assertions.sql",
];

/**
 * Recent additive migrations verified by a rolled-back down -> up round-trip on the bootstrapped stack.
 * A pair may name a `seed` file, sent between down and up, and a `check` file, sent after up. `unwind` names the down files of
 * later migrations that build on this one, sent first; the ROLLBACK brings them back. `clear` runs before all of them.
 * `refuses` holds the rows that its down file must stop over (REFUSALS), each tried in a transaction of its own.
 */
export const ROLLBACK_ROUNDTRIP_MIGRATIONS = [{
  name: "0170_agent_receiving_proposals", up: "supabase/migrations/0170_agent_receiving_proposals.sql",
  down: "supabase/migrations/down/0170_agent_receiving_proposals.down.sql",
  unwind: ["supabase/migrations/down/0196_ask_count_baseline.down.sql"],
}, {
  name: "0171_agent_conversation_state", up: "supabase/migrations/0171_agent_conversation_state.sql",
  down: "supabase/migrations/down/0171_agent_conversation_state.down.sql",
}, {
  name: "0172_agent_count_proposals", up: "supabase/migrations/0172_agent_count_proposals.sql",
  down: "supabase/migrations/down/0172_agent_count_proposals.down.sql",
}, {
  name: "0173_agent_catalog_search", up: "supabase/migrations/0173_agent_catalog_search.sql",
  down: "supabase/migrations/down/0173_agent_catalog_search.down.sql",
}, {
  name: "0174_agent_stock_summary", up: "supabase/migrations/0174_agent_stock_summary.sql",
  down: "supabase/migrations/down/0174_agent_stock_summary.down.sql",
}, {
  name: "0175_restaurant_onboarding", up: "supabase/migrations/0175_restaurant_onboarding.sql",
  down: "supabase/migrations/down/0175_restaurant_onboarding.down.sql",
  unwind: [...STOCK_AFTER_0197, "supabase/migrations/down/0197_correct_counted_delivery.down.sql"],
}, {
  name: "0176_service_write_offs", up: "supabase/migrations/0176_service_write_offs.sql",
  down: "supabase/migrations/down/0176_service_write_offs.down.sql",
  unwind: [...STOCK_AFTER_0197, "supabase/migrations/down/0197_correct_counted_delivery.down.sql"],
}, {
  name: "0177_write_off_guards", up: "supabase/migrations/0177_write_off_guards.sql",
  down: "supabase/migrations/down/0177_write_off_guards.down.sql",
}, {
  name: "0178_batch_setup_and_move", up: "supabase/migrations/0178_batch_setup_and_move.sql",
  down: "supabase/migrations/down/0178_batch_setup_and_move.down.sql",
  unwind: [...STOCK_AFTER_0197, "supabase/migrations/down/0197_correct_counted_delivery.down.sql"],
}, {
  name: "0179_venue_settings", up: "supabase/migrations/0179_venue_settings.sql",
  down: "supabase/migrations/down/0179_venue_settings.down.sql",
}, {
  name: "0182_disable_actor_with_account", up: "supabase/migrations/0182_disable_actor_with_account.sql",
  down: "supabase/migrations/down/0182_disable_actor_with_account.down.sql",
  seed: "supabase/tests/0182_roundtrip_seed.sql", check: "supabase/tests/0182_roundtrip_check.sql",
}, {
  name: "0184_close_batch_stock_commands", up: "supabase/migrations/0184_close_batch_stock_commands.sql",
  down: "supabase/migrations/down/0184_close_batch_stock_commands.down.sql",
}, {
  name: "0186_stock_read_speed", up: "supabase/migrations/0186_stock_read_speed.sql",
  down: "supabase/migrations/down/0186_stock_read_speed.down.sql",
}, {
  name: "0187_undo_before_count", up: "supabase/migrations/0187_undo_before_count.sql",
  down: "supabase/migrations/down/0187_undo_before_count.down.sql",
}, {
  name: "0190_operation_lookup", up: "supabase/migrations/0190_operation_lookup.sql",
  down: "supabase/migrations/down/0190_operation_lookup.down.sql",
}, {
  name: "0191_count_moved_stock", up: "supabase/migrations/0191_count_moved_stock.sql",
  down: "supabase/migrations/down/0191_count_moved_stock.down.sql",
  unwind: ["supabase/migrations/down/0195_undo_after_other_place.down.sql", "supabase/migrations/down/0194_count_reversed_delivery.down.sql"],
  seed: "supabase/tests/0191_roundtrip_seed.sql", check: "supabase/tests/0191_roundtrip_check.sql",
}, {
  name: "0192_receive_account_unit", up: "supabase/migrations/0192_receive_account_unit.sql",
  down: "supabase/migrations/down/0192_receive_account_unit.down.sql",
}, {
  name: "0193_correct_before_count", up: "supabase/migrations/0193_correct_before_count.sql",
  down: "supabase/migrations/down/0193_correct_before_count.down.sql",
  unwind: [...STOCK_AFTER_0197, "supabase/migrations/down/0197_correct_counted_delivery.down.sql"],
}, {
  name: "0194_count_reversed_delivery", up: "supabase/migrations/0194_count_reversed_delivery.sql",
  down: "supabase/migrations/down/0194_count_reversed_delivery.down.sql",
}, {
  name: "0195_undo_after_other_place", up: "supabase/migrations/0195_undo_after_other_place.sql",
  down: "supabase/migrations/down/0195_undo_after_other_place.down.sql",
}, {
  name: "0196_ask_count_baseline", up: "supabase/migrations/0196_ask_count_baseline.sql",
  down: "supabase/migrations/down/0196_ask_count_baseline.down.sql",
  seed: "supabase/tests/0196_roundtrip_seed.sql", check: "supabase/tests/0196_roundtrip_check.sql",
}, {
  name: "0197_correct_counted_delivery", up: "supabase/migrations/0197_correct_counted_delivery.sql",
  down: "supabase/migrations/down/0197_correct_counted_delivery.down.sql",
  unwind: STOCK_AFTER_0197,
}, ...MEMBER_MIGRATIONS.map((name, index) => ({
  name, up: `supabase/migrations/${name}.sql`, down: `supabase/migrations/down/${name}.down.sql`, clear: NO_MEMBERS,
  ...(REFUSALS[name] && { refuses: REFUSALS[name] }),
  ...(index < MEMBER_MIGRATIONS.length - 1 && { unwind: MEMBER_MIGRATIONS.slice(index + 1).map((later) => `supabase/migrations/down/${later}.down.sql`).reverse() }),
})), {
  name: "0221_cellar_import", up: "supabase/migrations/0221_cellar_import.sql", down: "supabase/migrations/down/0221_cellar_import.down.sql",
}];

/** Python source-contract suites governing multi-session concurrency folders. */
export const CONCURRENCY_CONTRACT_SUITES = [
  "supabase/tests/0164-concurrency/source_contract.test.py", "supabase/tests/0168-exact-count/source_contract.test.py",
  "supabase/tests/0169-abandon-prepared/source_contract.test.py", "supabase/tests/0175-concurrency/source_contract.test.py",
  "supabase/tests/0182-concurrency/source_contract.test.py",
];

/** Directories holding multi-session concurrency helper SQL or included fixtures. */
export const CONCURRENCY_HELPER_DIRS = [
  "supabase/tests/0153-concurrency", "supabase/tests/0164-concurrency", "supabase/tests/0168-exact-count", "supabase/tests/0169-abandon-prepared",
  "supabase/tests/0175-concurrency", "supabase/tests/0182-concurrency",
];
export const FIXTURE_DIR = "supabase/tests/fixtures";

/** One forward suite as sent: cluster check, pgTAP prelude, then the file inside BEGIN ... ROLLBACK.
 * The marker set after BEGIN must still hold after the file, or the suite fails (the boundary). */
export function forwardSuiteScript(path, systemIdentifier, root = REPO_ROOT, marker = randomBytes(16).toString("hex")) {
  const text = preflightForwardSuite(path, root);
  const check = `do $forward_runner$ begin if current_setting('terroir.forward_runner', true) is distinct from '${marker}' then raise exception 'FORWARD_SUITE_LEFT_RUNNER_TRANSACTION'; end if; end $forward_runner$;`;
  return `${clusterGuardSql(systemIdentifier)}\n${PGTAP_PRELUDE}BEGIN;\nset local terroir.forward_runner = '${marker}';\n${text}\n${check}\nROLLBACK;\n`;
}

/** psql in the database container as stack.mjs runs it, with the client encoding pinned to UTF8. */
export function forwardPsql(spawn = spawnSync) {
  return (args, input, container) => {
    const result = spawn("docker", ["exec", "-i", "-e", "PGCLIENTENCODING=UTF8", container, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1",
      "-U", "postgres", "-d", "postgres", ...args], { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: PSQL_TIMEOUT_MS, killSignal: "SIGKILL" });
    if (result.status === 0) return result.stdout.trim();
    const why = result.error ? result.error.message : (result.stderr || "").trim().slice(0, 2000);
    throw Object.assign(new Error(`psql failed (exit ${result.status ?? result.signal}): ${redact(why)}`), { stdout: result.stdout });
  };
}

/** The `not ok` lines of a TAP stream with the diagnostics that follow each, and any bail out. */
export function failedTapLines(text) {
  const out = [];
  let failing = false;
  for (const line of text.split("\n").map((l) => l.replace(/\r$/, ""))) {
    if (/^not ok \d+/.test(line) || /^Bail out!/i.test(line)) { out.push(line); failing = true; }
    else if (failing && line.startsWith("#") && !/^# Looks like/.test(line)) out.push(line);
    else failing = false;
  }
  return out;
}

const MODES = new Set(["forward", "rollback", "concurrency", "inventory"]);

/** One mode; forward and rollback read the migration history, so only they take the flag. Rollback also takes one version. */
export function parseArgs(argv) {
  const { rest: [mode, ...extra], allowLegacy } = takeLegacyHistoryFlag(argv);
  const only = mode === "rollback" && extra.length === 1 && ROLLBACK_ROUNDTRIP_MIGRATIONS.some((pair) => pair.name.startsWith(`${extra[0]}_`) && /^\d{4}$/.test(extra[0])) ? extra[0] : null;
  if (extra.length > (only ? 1 : 0) || !MODES.has(mode) || (allowLegacy && mode !== "forward" && mode !== "rollback")) {
    throw new Error(`usage: node scripts/db/sql-suites.mjs <${[...MODES].join("|")}> (forward and rollback also take ${LEGACY_HISTORY_FLAG}; rollback takes one version of its list)`);
  }
  return { mode, allowLegacy, ...(only ? { only } : {}) };
}

function walkFiles(dir, root) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, root));
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}

/** Verifies every .sql and .py file under supabase/tests/ belongs to exactly one category. */
export function auditSqlSuiteInventory(root = REPO_ROOT) {
  const files = walkFiles(resolve(root, "supabase/tests"), root);
  const declared = new Map();
  const add = (list, category) => {
    for (const file of list) {
      if (declared.has(file)) throw new Error(`Duplicate SQL suite classification: ${file} (${declared.get(file)} and ${category})`);
      declared.set(file, category);
    }
  };
  add(FORWARD_SQL_SUITES, "forward");
  add(KNOWN_FAILING_LEGACY_SUITES, "known-failing");
  add(HISTORICAL_SQL_SUITES, "historical");
  add(ROLLBACK_DOWN_ASSERTIONS, "rollback");
  add(ROLLBACK_ROUNDTRIP_MIGRATIONS.flatMap(({ seed, check }) => [seed, check].filter(Boolean)), "rollback-roundtrip");
  add(CONCURRENCY_CONTRACT_SUITES, "concurrency-contract");

  const missing = [...declared.keys()].filter((file) => !existsSync(resolve(root, file)));
  const unclassified = [];
  for (const file of files) {
    if (declared.has(file)) continue;
    if (file.endsWith("/README.md")) continue;
    if (file.startsWith(`${FIXTURE_DIR}/`) && file.endsWith(".sql")) continue;
    if (CONCURRENCY_HELPER_DIRS.some((dir) => file.startsWith(`${dir}/`)) && file.endsWith(".sql")) continue;
    unclassified.push(file);
  }
  return { totalFiles: files.length, missing, unclassified };
}

function assertCleanInventory() {
  const audit = auditSqlSuiteInventory(REPO_ROOT);
  if (audit.missing.length || audit.unclassified.length) {
    throw new Error(`SQL suite manifest drift: missing=[${audit.missing.join(", ")}] unclassified=[${audit.unclassified.join(", ")}]`);
  }
}

/** What forward and rollback reach the stack through; a test hands main() stand-ins. */
const STACK = Object.freeze({
  lock: (command) => acquireStackLock({ command, worktree: REPO_ROOT }),
  status: candidateStatus, network: requireNetworkId, inspect: assertOwnedStack, readers: stackReaders, confirm: confirmCluster, query: pinnedQuery,
});

/**
 * The checks before any suite, made under the lock. Every statement goes to the database
 * container just inspected, by its full id, and that container's cluster must be the one
 * behind the canonical database URL.
 */
function checkedStack(stack, history, exec) {
  stack.status();
  const owned = { containers: stack.inspect(stack.network()) };
  const read = stack.readers(owned, exec);
  const systemIdentifier = stack.confirm({ read });
  assertHistoryMatches(forwardMigrations(resolve(REPO_ROOT, "supabase/migrations")), stack.query(owned), console.log, history);
  return { read, systemIdentifier };
}

function runForward(history, stack) {
  assertCleanInventory();
  // Every suite is checked before the lock is taken and before any of them runs.
  for (const path of FORWARD_SQL_SUITES) preflightForwardSuite(path);
  const release = stack.lock("db:test:forward");
  try {
    const { read, systemIdentifier } = checkedStack(stack, history, forwardPsql());
    let passed = 0, failed = 0, skipped = 0;
    for (const path of FORWARD_SQL_SUITES) {
      let counts, output = "";
      try {
        output = read.sql(forwardSuiteScript(path, systemIdentifier));
        counts = parseTap(output);
      } catch (error) {
        console.error(`${path}: ${error.message}`);
        output = typeof error.stdout === "string" ? error.stdout : "";
        counts = { passed: 0, failed: 1, skipped: 0 };
      }
      console.log(`${path}: passed ${counts.passed} skipped ${counts.skipped} failed ${counts.failed}`);
      for (const line of failedTapLines(output)) console.log(`  ${line}`);
      passed += counts.passed; failed += counts.failed; skipped += counts.skipped;
    }
    console.log(`NOT RUN (known failing legacy merge gap): ${KNOWN_FAILING_LEGACY_SUITES.join(", ")}`);
    console.log(`NOT RUN (historical pre-0152 contract): ${HISTORICAL_SQL_SUITES.join(", ")}`);
    if (failed > 0 || skipped > 0 || passed === 0) {
      throw new Error(`db:test:forward FAILED passed ${passed} skipped ${skipped} failed ${failed}`);
    }
    console.log(`db:test:forward ok suites ${FORWARD_SQL_SUITES.length} passed ${passed} skipped 0 failed 0`);
  } finally {
    release();
  }
}

/** The files of one pair as text, in the order they are sent. One that the check finds unsafe, or can't follow, is refused before anything is sent. */
function roundtripFiles(pair, root = REPO_ROOT) {
  return [...(pair.unwind ?? []), pair.down, pair.seed, pair.up, pair.check].filter(Boolean).map((file) => {
    const bytes = readFileSync(resolve(root, file)), problem = roundtripFileProblem(bytes);
    if (problem) throw new Error(`REFUSING: ${file} (round trip of ${pair.name}) ${problem}. The runner owns the transaction of every round trip (docs/runbooks/sql-suites.md).`);
    return bytes.toString("utf8");
  });
}

/** The last line a round trip prints. Without it the script was cut short, whatever psql's exit code says. */
const ROUND_TRIP_COMPLETE = "ROUND_TRIP_COMPLETE";

/** One pair as sent: its clearing if any, later downs if any, down, its seed if any, up, its check if any, all undone.
 * The marker set after BEGIN must still hold after the last file, or the round trip fails, as for a forward suite. With
 * AUTOCOMMIT off, whatever follows a commit that the check did not see is still rolled back. */
export function roundtripScript(pair, systemIdentifier, root = REPO_ROOT, marker = randomBytes(16).toString("hex")) {
  const check = `do $roundtrip_runner$ begin if current_setting('terroir.roundtrip_runner', true) is distinct from '${marker}' then raise exception 'ROUND_TRIP_LEFT_RUNNER_TRANSACTION'; end if; end $roundtrip_runner$;`;
  return ["\\set AUTOCOMMIT off", "BEGIN;", clusterGuardSql(systemIdentifier), `set local terroir.roundtrip_runner = '${marker}';`, pair.clear ?? "", ...roundtripFiles(pair, root),
    check, `select '${ROUND_TRIP_COMPLETE}';`, "ROLLBACK;"].join("\n");
}

/** What a refusal prints when the down file let the row go. */
const DOWN_DID_NOT_REFUSE = "DOWN_DID_NOT_REFUSE";

/** The real down file of a pair, sent while `row` is there. psql stops at its error; if there is none, the last line says so.
 * Notices are off, because the error text that comes back is cut and they would fill it. */
export function refusalScript(pair, row, systemIdentifier, root = REPO_ROOT) {
  return ["\\set AUTOCOMMIT off", "BEGIN;", clusterGuardSql(systemIdentifier), "set local client_min_messages=warning;", pair.clear ?? "", ...roundtripFiles({ name: pair.name, unwind: pair.unwind }, root),
    "set local session_replication_role=replica;", row, "set local session_replication_role=origin;", ...roundtripFiles({ name: pair.name, down: pair.down }, root),
    `select '${DOWN_DID_NOT_REFUSE}';`, "ROLLBACK;"].join("\n");
}

/** Sends a script that undoes all it does. Down files wait for their first lock alone, so the database's own cleaning of a table can stop one: then it is
 * sent again, three times in all. */
function sendUndone(read, script) {
  for (let left = 2; ; left -= 1) {
    try { return read.sql(script); } catch (thrown) {
      if (!left || !/^(?:psql failed .*: )?(?:psql:.*: )?ERROR: +could not obtain lock on relation /m.test(thrown.message)) throw thrown;
    }
  }
}

/** Each row that the down file of a pair must refuse over. Any other error, or none, fails the run. */
function checkRefusals(pair, read, systemIdentifier) {
  const { error, rows } = pair.refuses;
  for (const [what, row] of Object.entries(rows)) {
    let said = "no error";
    try { sendUndone(read, refusalScript(pair, row, systemIdentifier)); } catch (thrown) { said = thrown.message; }
    if (!new RegExp(`ERROR: +${error}$`, "m").test(said)) throw new Error(`the down file of ${pair.name} did not refuse ${what} with ${error}: ${said}`);
    console.log(`rollback refused with ${error} over ${what}: ${pair.name}`);
  }
}

function runRollback(history, stack, only) {
  assertCleanInventory();
  const downCheck = spawnSync("node", ["scripts/check-down-migrations.mjs"], { cwd: REPO_ROOT, stdio: "inherit" });
  if (downCheck.status !== 0) throw new Error(`downs:check failed (exit ${downCheck.status ?? 1})`);
  const pairs = ROLLBACK_ROUNDTRIP_MIGRATIONS.filter(({ name }) => !only || name.startsWith(`${only}_`));
  // Every file is checked before the lock is taken and before any pair runs.
  for (const pair of pairs) roundtripFiles(pair);
  const release = stack.lock("db:test:rollback");
  try {
    const { read, systemIdentifier } = checkedStack(stack, history, forwardPsql());
    for (const pair of pairs) {
      if (pair.refuses) checkRefusals(pair, read, systemIdentifier);
      const output = sendUndone(read, roundtripScript(pair, systemIdentifier));
      if (output.split("\n").at(-1) !== ROUND_TRIP_COMPLETE) throw new Error(`round trip of ${pair.name} did not run to its end`);
      console.log(`rollback down->up ${pair.check ? "check" : "smoke test"} ok (rolled back): ${pair.name}`);
    }
    if (only) console.log(`NOT RUN (only ${only} was asked for): ${ROLLBACK_ROUNDTRIP_MIGRATIONS.length - pairs.length} other round trip(s)`);
    console.log(`NOT RUN (historical down_assertions requiring step-down replay): ${ROLLBACK_DOWN_ASSERTIONS.join(", ")}`);
    console.log(`db:test:rollback ok smoke roundtrips ${pairs.length}`);
  } finally {
    release();
  }
}

function runConcurrency() {
  assertCleanInventory();
  for (const script of CONCURRENCY_CONTRACT_SUITES) {
    const result = spawnSync("python3", [script], { cwd: REPO_ROOT, stdio: "inherit" });
    if (result.status !== 0) throw new Error(`concurrency contract failed: ${script} (exit ${result.status ?? 1})`);
  }
  console.log(`db:test:concurrency ok contracts ${CONCURRENCY_CONTRACT_SUITES.length} (live multi-session barrier schedules remain separate runtime drills)`);
}

export function main(argv = process.argv.slice(2), stack = STACK) {
  const { mode, allowLegacy, only } = parseArgs(argv);
  assertCleanProcessEnvironment();
  if (mode === "inventory") {
    assertCleanInventory();
    console.log(JSON.stringify({
      forward: FORWARD_SQL_SUITES.length, knownFailingLegacy: KNOWN_FAILING_LEGACY_SUITES.length, historical: HISTORICAL_SQL_SUITES.length,
      rollbackDownAssertions: ROLLBACK_DOWN_ASSERTIONS.length, rollbackRoundtrips: ROLLBACK_ROUNDTRIP_MIGRATIONS.length,
      concurrencyContracts: CONCURRENCY_CONTRACT_SUITES.length,
    }));
    return;
  }
  if (mode === "concurrency") return runConcurrency();
  assertCandidateConfig();
  if (mode === "forward") return runForward({ allowLegacy }, stack);
  return runRollback({ allowLegacy }, stack, only);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
