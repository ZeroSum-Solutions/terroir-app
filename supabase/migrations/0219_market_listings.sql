-- 0219: listings of one's own sealed bottles, enquiries about them and offers. The contract is src/domains/pilot/market/port.ts, and its
-- decisions are the plain functions in market/rules.ts: listing_state_of is the same one, held to it by the suite's rows. The two people
-- finish everything outside Terroir: nothing here takes payment, holds a bottle or sends one.
-- Not here yet: history of a bottle on its listing (a command that names an entry is MARKET_HISTORY_CHANGED, and every read says there is
-- none), notices, and corrected years (no table keeps them, so `wineChanged` stays false).
-- Additive: three tables, a trigger each on physical_bottles, member_blocks, member_profiles and member_consents, twelve functions for
-- `authenticated`. Requires 0218. Replaces item_facts, can_see, could_open and is_party as 0218 has them: they learn the two kinds.
--
-- STOCK. A listing reads a bottle and never changes one. The trigger on physical_bottles only marks the listing and closes the offers that
-- wait: it changes no stock row and refuses nothing. No read gives a cost, a place, a note or the history of a bottle.
-- WHO READS. Members with a current age answer: listings on show, and one that they asked about. An enquiry opens for its two people.
-- LOCKS: the account, one's own profile or the pair (hold_pair), the person (assert_can_act), one's own grant (save_listing), the bottle
-- (create_listing alone), the listing, its offers, and a new chat last. Several listings go in order of id. Everything under a listing
-- changes only while it is locked, and nothing takes a bottle after a listing, so the trigger on bottles never waits in a circle. Whoever
-- may not know of a listing is told so before any lock of its seller or the listing: a wait would tell. The locks ask all again.
-- INBOX. The seller's yes opens a chat in the tables of 0216, with both people in it and no message (open_chat).
--
-- Refusals (SQLSTATE, message): 22023 MARKET_REQUEST_INVALID and MARKET_SELF, 23505 MARKET_KEY_CONFLICT, 42501 MARKET_NOT_FOUND, PT409
-- MARKET_BOTTLE_GONE, MARKET_BOTTLE_LISTED, MARKET_WINE_NEEDED, MARKET_HISTORY_CHANGED, MARKET_LISTING_CHANGED, MARKET_NOT_NOW,
-- MARKET_ENQUIRED, MARKET_OFFER_GONE and MARKET_TERMS_CHANGED, and those of 0199 to 0206.
do $$begin
 if to_regprocedure('public.read_wine_story(uuid,uuid,text,text)') is null then raise exception using errcode='55000',message='MARKET_LISTINGS_REQUIRES_0218';end if;end $$;
-- A person's words: trimmed, up to 1,000 characters, line breaks allowed.
create function member_internal.market_words_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(member_internal.words_ok(p,1000) and p !~ '^[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]|[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$',false) $$;
-- Whole minor units as digits, in one of the currencies of the port. No amount is ever a float.
create function member_internal.market_price_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(member_internal.keys_are(p,array['amountMinor','currency']) and jsonb_typeof(p->'amountMinor')='string' and p->>'amountMinor' ~ '^[1-9][0-9]{0,11}$'
  and p->'currency' in ('"USD"','"EUR"','"GBP"','"CAD"','"AUD"','"JPY"','"KWD"'),false) $$;
-- `bottle_gone`: the bottle was opened, finished or retired since. `wiped_at`: its seller left. The size is a copy, so a reader never
-- needs the bottle. The wine is the page as it was when the seller saved.
create table public.listings (
 listing_id uuid primary key default gen_random_uuid(),
 seller_id uuid not null references public.member_profiles(member_id) on delete restrict,
 bottle_id uuid not null, owner_tenant_id uuid not null, size_ml integer not null check(size_ml between 50 and 30000),
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 edition_id uuid references public.wine_page_editions(edition_id) on delete restrict,
 amount_minor bigint check(amount_minor between 1 and 999999999999), currency text check(currency in ('USD','EUR','GBP','CAD','AUD','JPY','KWD')),
 note text check(note is null or member_internal.market_words_ok(note)),
 version bigint not null default 1 check(version>0), listed_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null, bottle_gone boolean not null default false,
 outcome text check(outcome in ('finished','taken_down')), ended_at timestamptz, wiped_at timestamptz,
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict,
 check((amount_minor is null)=(currency is null)), check((outcome is null)=(ended_at is null)),
 check(wiped_at is null or (outcome is not null and amount_minor is null and note is null))
);
create unique index listings_one_live_idx on public.listings(bottle_id) where outcome is null;
create index listings_on_show_idx on public.listings(listed_at desc,listing_id) where outcome is null;
create index listings_seller_idx on public.listings(seller_id,listed_at desc,listing_id);
create index listings_wine_idx on public.listings(wine_id);
create table public.listing_enquiries (
 enquiry_id uuid primary key default gen_random_uuid(),
 listing_id uuid not null references public.listings(listing_id) on delete restrict,
 buyer_id uuid not null references public.member_profiles(member_id) on delete restrict,
 words text check(words is null or member_internal.market_words_ok(words)),
 asked_at timestamptz not null default clock_timestamp(),
 chat_id uuid references public.conversations(chat_id) on delete restrict,
 deleted_at timestamptz, unique(listing_id,buyer_id), unique(enquiry_id,listing_id), check((words is null)=(deleted_at is not null))
);
create index listing_enquiries_buyer_idx on public.listing_enquiries(buyer_id,asked_at desc,enquiry_id);
-- `buyer_terms` and `seller_terms`: the version of the wording that each of the two said yes to.
create table public.listing_offers (
 offer_id uuid primary key default gen_random_uuid(),
 enquiry_id uuid not null, listing_id uuid not null, amount_minor bigint not null check(amount_minor between 1 and 999999999999),
 currency text not null check(currency in ('USD','EUR','GBP','CAD','AUD','JPY','KWD')),
 buyer_terms text not null check(buyer_terms ~ '^[a-z0-9-]{1,40}$'), seller_terms text check(seller_terms ~ '^[a-z0-9-]{1,40}$'),
 state text not null default 'waiting' check(state in ('waiting','accepted','declined','withdrawn','closed')),
 made_at timestamptz not null default clock_timestamp(), settled_at timestamptz,
 foreign key(enquiry_id,listing_id) references public.listing_enquiries(enquiry_id,listing_id) on delete restrict,
 check((state='waiting')=(settled_at is null)), check(state<>'accepted' or seller_terms is not null)
);
create unique index listing_offers_one_accepted_idx on public.listing_offers(listing_id) where state='accepted';
create unique index listing_offers_one_standing_idx on public.listing_offers(enquiry_id) where state in ('waiting','accepted');
create index listing_offers_listing_idx on public.listing_offers(listing_id,state);
create index listing_offers_enquiry_idx on public.listing_offers(enquiry_id,made_at desc);

insert into public.surface_switches(kind,is_on) values('listing',false),('listing_enquiry',false);
insert into public.write_allowances(action,hourly) values('listing',20),('enquiry',20),('offer',30),('answer',60);
-- listingState of market/rules.ts.
create function member_internal.listing_state_of(p_ended boolean,p_agreed boolean,p_bottle_gone boolean,p_seller_away boolean,p_expired boolean) returns text language sql immutable set search_path='' as $$
 select case when p_ended then 'ended' when p_agreed then 'agreed' when p_bottle_gone then 'bottle_gone' when p_seller_away then 'paused' when p_expired then 'expired' else 'open' end $$;
create function member_internal.listing_state(l public.listings) returns text language sql stable security definer set search_path='' as $$
 select member_internal.listing_state_of(l.outcome is not null,exists(select 1 from public.listing_offers o where o.listing_id=l.listing_id and o.state='accepted'),l.bottle_gone,
  (select member_internal.is_suspended(p.actor_id) or not (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=l.seller_id),l.expires_at<=clock_timestamp()) $$;
create function member_internal.market_terms() returns text language sql immutable set search_path='' as $$select 'market-terms-test-1'::text$$;
create function member_internal.market_price(p_amount bigint,p_currency text) returns jsonb language sql immutable set search_path='' as $$
 select case when p_amount is not null then jsonb_build_object('amountMinor',p_amount::text,'currency',p_currency) end $$;
-- For the moderation desk: 18000 is EUR 180.00, or JPY 18000.
create function member_internal.price_words(p_amount bigint,p_currency text) returns text language sql immutable set search_path='' as $$
 select p_currency||' '||case p_currency when 'JPY' then p_amount::text when 'KWD' then (p_amount*0.001)::numeric(20,3)::text else (p_amount*0.01)::numeric(20,2)::text end $$;
-- canSeeListing and canReportListing. Whoever asked about it still sees it off show, but not while it is
-- paused: that would tell of a suspension. What an account that was turned off wrote opens for nobody else. A report looks past that, as past a block.
create function member_internal.listing_opens(p_viewer uuid,l public.listings,p_report boolean) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select l.wiped_at is null and not member_internal.is_hidden('listing',l.listing_id) and v.joined and case when a.actor_id=p_viewer then not p_report else v.age_confirmed
   and (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or (member_internal.standing(a.member_id)).consent_withdrawn or not (member_internal.standing(a.member_id)).joined))
   and (n.state='open' or ((p_report or n.state<>'paused') and exists(select 1 from public.listing_enquiries q join public.member_profiles b on b.member_id=q.buyer_id
    where q.listing_id=l.listing_id and q.deleted_at is null and b.actor_id=p_viewer and b.closed_at is null))) end
  from public.member_profiles a cross join lateral member_internal.actor_standing(p_viewer) v cross join lateral (select member_internal.listing_state(l) state) n
  where a.member_id=l.seller_id),false) $$;
-- canSeeEnquiry and canReportEnquiry: its writer, and the seller whom it was written to.
create function member_internal.enquiry_opens(p_viewer uuid,q public.listing_enquiries,p_report boolean) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select q.deleted_at is null and not member_internal.is_hidden('listing_enquiry',q.enquiry_id) and v.joined and case when b.actor_id=p_viewer then not p_report
   else a.actor_id=p_viewer and a.closed_at is null and v.age_confirmed and (p_report or not (member_internal.blocked_between(p_viewer,b.actor_id) or (member_internal.standing(b.member_id)).consent_withdrawn or not (member_internal.standing(b.member_id)).joined)) end
  from public.listings l join public.member_profiles a on a.member_id=l.seller_id join public.member_profiles b on b.member_id=q.buyer_id
   cross join lateral member_internal.actor_standing(p_viewer) v where l.listing_id=q.listing_id),false) $$;
-- As 0218 has it, with listings and enquiries.
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item
 union all
 select a.member_id,a.actor_id,true,w.merged_into is not null,w.added_at,
  concat_ws(E'\n',w.producer,w.name,'Style: '||w.style,'Country: '||w.country,'Region: '||w.region,'Grapes: '||nullif(array_to_string(w.grapes,', '),'')),'[]'::jsonb
 from public.wine_pages w join public.member_profiles a on a.member_id=w.added_by where p_kind='wine_page' and w.wine_id=p_item
 union all
 select a.member_id,a.actor_id,false,t.deleted_at is not null,t.posted_at,coalesce(t.text,''),member_internal.item_photos_for_report('post',t.post_id)
 from public.posts t join public.member_profiles a on a.member_id=t.author_member_id where p_kind='post' and t.post_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.written_at,coalesce(c.text,''),'[]'::jsonb
 from public.comments c join public.member_profiles a on a.member_id=c.author_member_id where p_kind='comment' and c.comment_id=p_item
 union all
 select a.member_id,a.actor_id,false,m.deleted_at is not null,m.written_at,coalesce(nullif(concat_ws(E'\n',m.text,(select concat_ws(' ',n.w->>'producer',n.w->>'name',n.w->>'vintage')
   from (select member_internal.name_wine(m.wine_id,m.edition_id) w) n where n.w is not null)),''),''),member_internal.item_photos_for_report('message',m.message_id)
 from public.messages m join public.member_profiles a on a.member_id=m.writer_id where p_kind='message' and m.message_id=p_item
 union all
 select a.member_id,a.actor_id,true,l.removed_at is not null,l.published_at,member_internal.lesson_words(v),'[]'::jsonb
 from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v join public.member_profiles a on a.member_id=v.published_by
 where p_kind='lesson' and l.lesson_id=p_item
 union all
 select a.member_id,a.actor_id,false,l.wiped_at is not null,l.listed_at,concat_ws(E'\n',nullif(concat_ws(' ',n.w->>'producer',n.w->>'name',replace(n.w->>'vintage','non_vintage','non-vintage')),''),
  member_internal.price_words(l.amount_minor,l.currency),l.note),'[]'::jsonb
 from public.listings l join public.member_profiles a on a.member_id=l.seller_id cross join lateral (select member_internal.name_wine(l.wine_id,l.edition_id) w) n
 where p_kind='listing' and l.listing_id=p_item
 union all
 select a.member_id,a.actor_id,false,q.deleted_at is not null,q.asked_at,coalesce(q.words,''),'[]'::jsonb
 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where p_kind='listing_enquiry' and q.enquiry_id=p_item $$;
-- As 0218 has it, with the two kinds.
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
begin if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 -- Everyone, while the page itself stands. One that was merged is gone: a lane asks wine_now first.
 if p_kind='wine_page' then return exists(select 1 from member_internal.wine_now(p_item,null) n where n.wine_id=p_item);end if;
 -- Its owner, on the same terms as the commands and the reads. Anyone else gets a no: the photo may be on a post too.
 if p_kind='storage_unit' then return exists(select 1 from public.storage_units u join public.personal_contexts c on c.id=u.owner_tenant_id
  join public.tenants t on t.id=c.id and t.archived_at is null join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id
  and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null where u.unit_id=p_item and c.owner_actor_id=p_viewer);end if;
 if p_kind='post' then return exists(select 1 from public.posts t where t.post_id=p_item and t.deleted_at is null) and member_internal.post_opens(p_viewer,p_item,false);end if;
 if p_kind='comment' then return coalesce((select member_internal.post_opens(p_viewer,c.post_id,false) and member_internal.comment_opens(p_viewer,c,false) from public.comments c where c.comment_id=p_item),false);end if;
 if p_kind='message' then return member_internal.message_opens(p_viewer,p_item,false);end if;
 -- Everyone, whatever stands between them and the moderator who wrote it.
 if p_kind='lesson' then return exists(select 1 from public.lessons l where l.lesson_id=p_item and l.removed_at is null) and not member_internal.is_hidden('lesson',p_item);end if;
 if p_kind='listing' then return coalesce((select member_internal.listing_opens(p_viewer,l,false) from public.listings l where l.listing_id=p_item),false);end if;
 if p_kind='listing_enquiry' then return coalesce((select member_internal.enquiry_opens(p_viewer,q,false) from public.listing_enquiries q where q.enquiry_id=p_item),false);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end $$;
-- As 0218 has it, with the two kinds.
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item) when 'lesson' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false)
  when 'message' then member_internal.message_opens(p_actor,p_item,true)
  when 'listing' then coalesce((select member_internal.listing_opens(p_actor,l,true) from public.listings l where l.listing_id=p_item),false)
  when 'listing_enquiry' then coalesce((select member_internal.enquiry_opens(p_actor,q,true) from public.listing_enquiries q where q.enquiry_id=p_item),false) else false end $$;
-- As 0218 has it, with the two kinds: everyone who asked about a listing, and both sides of an enquiry.
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment','message','lesson','listing','listing_enquiry'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor)
  or (p_kind='message' and exists(select 1 from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id
   where t.message_id=p_item and p.actor_id=p_actor))
  or (p_kind='lesson' and exists(select 1 from public.lesson_versions v join public.member_profiles a on a.member_id=v.published_by where v.lesson_id=p_item and a.actor_id=p_actor))
  or (p_kind='listing' and exists(select 1 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where q.listing_id=p_item and a.actor_id=p_actor))
  or (p_kind='listing_enquiry' and exists(select 1 from public.listing_enquiries q join public.listings l on l.listing_id=q.listing_id
   join public.member_profiles a on a.member_id=l.seller_id where q.enquiry_id=p_item and a.actor_id=p_actor));end $$;
-- One bottle of this person's own cellar, on the terms of read_personal_bottle_history, and the wine page it is linked to.
create function member_internal.own_bottle(p_actor uuid,p_bottle uuid,out tenant_id uuid,out size_ml integer,out sealed boolean,out wine_id uuid,out edition_id uuid,out dated boolean) returns setof record language sql stable security definer set search_path='' as $$
 select b.owner_tenant_id,b.captured_capacity_ml,b.status='sealed' and not b.retired,w.wine_id,w.edition_id,r.vintage_kind<>'unknown'
 from public.physical_bottles b join public.personal_contexts c on c.id=b.owner_tenant_id and c.owner_actor_id=p_actor
  join public.tenants t on t.id=c.id and t.archived_at is null
  join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null
  join public.stock_lots s on s.id=b.lot_id join public.pilot_packages k on k.id=s.package_id join public.pilot_releases r on r.id=k.release_id
  left join lateral member_internal.linked_wine(b.owner_tenant_id,r.id) w on true
 where b.id=p_bottle and b.venue_id is null limit 1 $$;
-- Closes the offers that wait, and with p_accepted the accepted one too, of one buyer or of all. The caller holds the listing. Nothing
-- changes the offers on an ended one.
create function member_internal.close_offers(p_listing uuid,p_accepted boolean,p_buyer uuid) returns void language sql volatile security definer set search_path='' as $$
 update public.listing_offers o set state='closed',settled_at=greatest(clock_timestamp(),o.made_at) from public.listing_enquiries q,public.listings l
 where o.listing_id=p_listing and q.enquiry_id=o.enquiry_id and l.listing_id=o.listing_id and l.outcome is null
  and (o.state='waiting' or (p_accepted and o.state='accepted')) and (p_buyer is null or q.buyer_id=p_buyer) $$;
-- A bottle that is opened, finished or retired. It refuses nothing, and touches no stock.
create function member_internal.flag_listing() returns trigger language plpgsql security definer set search_path='' as $$
declare listing uuid;begin select l.listing_id into listing from public.listings l where l.bottle_id=new.id and l.outcome is null for update;
 if found then
  perform member_internal.close_offers(listing,false,null);update public.listings l set bottle_gone=true where l.listing_id=listing;
 end if;
 return null;end $$;
create trigger physical_bottles_flag_listing_trg after update of status,retired on public.physical_bottles for each row
 when (new.venue_id is null and ((old.status='sealed' and new.status<>'sealed') or (new.retired and not old.retired))) execute function member_internal.flag_listing();
-- A block ends what the two agreed or offered, also an accepted offer, and it isn't said why.
create function member_internal.end_offers() returns trigger language plpgsql security definer set search_path='' as $$
declare x record;begin for x in select l.listing_id,q.buyer_id from public.listings l join public.listing_enquiries q on q.listing_id=l.listing_id
   join public.member_profiles a on a.member_id=l.seller_id join public.member_profiles b on b.member_id=q.buyer_id
  where l.outcome is null and ((a.actor_id=new.blocker_actor_id and b.actor_id=new.blocked_actor_id) or (a.actor_id=new.blocked_actor_id and b.actor_id=new.blocker_actor_id))
  order by l.listing_id for update of l loop
  perform member_internal.close_offers(x.listing_id,true,x.buyer_id);
 end loop;
 return null;end $$;
create trigger member_blocks_end_offers_trg after insert on public.member_blocks for each row execute function member_internal.end_offers();
-- A profile that closes, by any path: its listings end without their words, and its enquiries lose theirs. After end_chats, by its name.
create function member_internal.end_listings() returns trigger language plpgsql security definer set search_path='' as $$
declare x record; begin
 for x in select l.listing_id,l.seller_id from public.listings l where l.seller_id=new.member_id or l.listing_id in (select q.listing_id from public.listing_enquiries q where q.buyer_id=new.member_id)
  order by l.listing_id for update loop
  perform member_internal.close_offers(x.listing_id,true,case when x.seller_id<>new.member_id then new.member_id end);
 end loop;
 update public.listings l set outcome=coalesce(l.outcome,'taken_down'),ended_at=coalesce(l.ended_at,clock_timestamp()),wiped_at=clock_timestamp(),amount_minor=null,currency=null,note=null
  where l.seller_id=new.member_id and l.wiped_at is null;
 update public.listing_enquiries q set words=null,deleted_at=clock_timestamp() where q.buyer_id=new.member_id and q.deleted_at is null;
 return null;end $$;
create trigger member_profiles_end_listings_trg after update of closed_at on public.member_profiles for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_listings();
-- Taking a consent back waits for whoever is reaching this person now (lock_pair), and whoever comes after it finds the no.
create function member_internal.hold_consent() returns trigger language plpgsql security definer set search_path='' as $$
begin perform 1 from public.member_profiles p where p.member_id=new.member_id for no key update;return new;end $$;
create trigger member_consents_hold_trg before insert on public.member_consents for each row when (not new.agreed) execute function member_internal.hold_consent();
-- The one chat of two people with both of them in it, or a new one when either had left it. The caller holds the pair (hold_pair), and
-- both have said yes: the buyer asked, and the seller answers. As send_message does it, without a message: a chat that was there keeps its time.
create function member_internal.open_chat(p_mine public.member_profiles,p_other uuid) returns uuid language plpgsql volatile security definer set search_path='' as $$
declare n record;chat uuid;stamp timestamptz;begin select * into n from member_internal.next_with(p_mine,p_other);
 if n.state='open' then return n.chat_id;end if;if n.next like 'new%' then stamp:=greatest(clock_timestamp(),n.at+interval '1 microsecond',n.other_left_at+interval '1 microsecond');
  insert into public.conversations(at) values(stamp) returning conversations.chat_id into chat;
  insert into public.conversation_members(chat_id,member_id,other_id,joined) values(chat,p_mine.member_id,p_other,true),(chat,p_other,p_mine.member_id,true);
 else
  chat:=n.chat_id;update public.conversation_members m set joined=true,left_at=null where m.chat_id=chat;
 end if;
 return chat;end $$;
-- The shape of every command, by marketCommandSchema.
create function member_internal.market_command_ok(c jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(c)<>'object' then false else case c->>'kind'
  when 'create_listing' then member_internal.keys_are(c,array['kind','bottleId','wine','price','note','historyIds']) and member_internal.uuid_ok(c->'bottleId')
   and member_internal.keys_are(c->'wine',array['wineId','editionId']) and member_internal.uuid_ok(c->'wine'->'wineId') and (c->'wine'->'editionId'='null' or member_internal.uuid_ok(c->'wine'->'editionId'))
  when 'change_listing' then member_internal.keys_are(c,array['kind','listingId','seenVersion','price','note','historyIds']) and member_internal.uuid_ok(c->'listingId')
  when 'end_listing' then member_internal.keys_are(c,array['kind','listingId','outcome','acceptedOfferId']) and member_internal.uuid_ok(c->'listingId') and c->'outcome' in ('"finished"','"taken_down"') and (c->'acceptedOfferId'='null' or member_internal.uuid_ok(c->'acceptedOfferId'))
  when 'reopen_listing' then member_internal.keys_are(c,array['kind','listingId','acceptedOfferId']) and member_internal.uuid_ok(c->'listingId') and member_internal.uuid_ok(c->'acceptedOfferId')
  when 'enquire' then member_internal.keys_are(c,array['kind','listingId','words']) and member_internal.uuid_ok(c->'listingId') and jsonb_typeof(c->'words')='string' and member_internal.market_words_ok(c->>'words')
  when 'answer_enquiry' then member_internal.keys_are(c,array['kind','enquiryId']) and member_internal.uuid_ok(c->'enquiryId')
  when 'make_offer' then member_internal.keys_are(c,array['kind','enquiryId','seenVersion','price','terms']) and member_internal.uuid_ok(c->'enquiryId') and member_internal.market_price_ok(c->'price')
  when 'accept_offer' then member_internal.keys_are(c,array['kind','offerId','terms']) and member_internal.uuid_ok(c->'offerId')
  when 'withdraw_offer' then member_internal.keys_are(c,array['kind','offerId']) and member_internal.uuid_ok(c->'offerId')
  when 'decline_offer' then member_internal.keys_are(c,array['kind','offerId']) and member_internal.uuid_ok(c->'offerId') end
  and (not c ? 'seenVersion' or (c->'seenVersion')::text ~ '^[1-9][0-9]{0,15}$') and (not c ? 'terms' or (c->'terms')::text ~ '^"[a-z0-9-]{1,40}"$')
  and (not c ? 'historyIds' or (case when jsonb_typeof(c->'historyIds')='array' then jsonb_array_length(c->'historyIds')<=20
    and (select coalesce(bool_and(member_internal.uuid_ok(i)),true) and count(*)=count(distinct i) from jsonb_array_elements(c->'historyIds') i) else false end
   and (c->'price'='null' or member_internal.market_price_ok(c->'price')) and (c->'note'='null' or (jsonb_typeof(c->'note')='string' and member_internal.market_words_ok(c->>'note'))))) end,false) $$;
-- What every command starts with. `prior`: this key was carried out already.
create function member_internal.market_begin(p_key uuid,p_command jsonb,p_kinds text[],out mine public.member_profiles,out prior jsonb) returns record language plpgsql volatile security definer set search_path='' as $$
begin
 if p_key is null or not coalesce(p_command->>'kind'=any(p_kinds),false) or not member_internal.market_command_ok(p_command) then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('MARKET',mine.actor_id,'market_'||(p_command->>'kind'),p_key,p_command);end $$;
-- One's own profile and, when there is another person, the two of them: a leaving, a block or a chat of theirs goes first or waits. Whoever may not act now makes nobody wait. assert_can_act asks it again behind the lock.
create function member_internal.market_hold(p_mine public.member_profiles,p_other uuid) returns void language plpgsql volatile security definer set search_path='' as $$
begin if p_other<>p_mine.member_id then perform member_internal.assert_standing(p_mine.actor_id);
  if not exists(select 1 from public.surface_switches w where w.kind='listing_enquiry' and w.is_on) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;perform member_internal.hold_pair(p_mine,p_other);return;end if;
 perform 1 from public.member_profiles p where p.member_id=p_mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;end $$;
create function member_internal.market_done(p_mine public.member_profiles,p_key uuid,p_command jsonb,p_about jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare answer text:='market_'||(p_command->>'kind');begin
 if answer not in ('market_create_listing','market_change_listing','market_end_listing','market_reopen_listing','market_enquire','market_answer_enquiry','market_make_offer','market_withdraw_offer','market_accept_offer','market_decline_offer') then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 return member_internal.remember(p_mine.actor_id,answer,p_key,p_command,jsonb_build_object('version',1,'operationKey',p_key,'kind',p_command->>'kind')||p_about);end $$;
create function public.save_listing(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;w record;amount bigint;coin text:=p_command->'price'->>'currency';
 words text:=p_command->>'note';stamp timestamptz;about jsonb:='{}';begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['create_listing','change_listing']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;perform member_internal.market_hold(mine,mine.member_id);perform member_internal.assert_can_act(mine.actor_id,'listing','listing');
 amount:=(p_command->'price'->>'amountMinor')::bigint;
 -- The right to this collection, held before anything of it: taking it away goes first, or waits.
 perform 1 from public.personal_contexts c join public.tenants t on t.id=c.id join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id where c.owner_actor_id=mine.actor_id for share of t,g;
 if p_command->>'kind'='create_listing' then
  about:=jsonb_build_object('bottleId',p_command->'bottleId');
  l.bottle_id:=(p_command->>'bottleId')::uuid;
  if not exists(select 1 from member_internal.own_bottle(mine.actor_id,l.bottle_id)) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
  -- Read only. Somebody opening it at this moment goes first, or waits and then finds the listing to mark.
  perform 1 from public.physical_bottles x where x.id=l.bottle_id for share;
  select * into w from member_internal.own_bottle(mine.actor_id,l.bottle_id);
  if not found then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
  if not w.sealed then raise exception using errcode='PT409',message='MARKET_BOTTLE_GONE';end if;
  if exists(select 1 from public.listings x where x.bottle_id=l.bottle_id and x.outcome is null) then raise exception using errcode='PT409',message='MARKET_BOTTLE_LISTED';end if;
 else
  select * into l from public.listings x where x.listing_id=(p_command->>'listingId')::uuid and x.seller_id=mine.member_id for update;
  if not found or not member_internal.listing_opens(mine.actor_id,l,false) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
  if member_internal.listing_state(l) not in ('open','expired') then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
  if l.version::text<>p_command->>'seenVersion' then raise exception using errcode='PT409',message='MARKET_LISTING_CHANGED';end if;
  select * into w from member_internal.own_bottle(mine.actor_id,l.bottle_id);
  if not found then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 end if;
 if member_internal.name_wine(w.wine_id,w.edition_id) is null then raise exception using errcode='PT409',message='MARKET_WINE_NEEDED';end if;
 if p_command ? 'wine' and not exists(select 1 from member_internal.wine_now((p_command->'wine'->>'wineId')::uuid,(p_command->'wine'->>'editionId')::uuid) n where n.wine_id=w.wine_id and n.edition_id is not distinct from w.edition_id) then
  raise exception using errcode='PT409',message='MARKET_LISTING_CHANGED';end if;if p_command->'historyIds'<>'[]' then raise exception using errcode='PT409',message='MARKET_HISTORY_CHANGED';end if;
 stamp:=clock_timestamp();
 if p_command->>'kind'='create_listing' then
  insert into public.listings(seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,edition_id,amount_minor,currency,note,listed_at,expires_at)
   values(mine.member_id,l.bottle_id,w.tenant_id,w.size_ml,w.wine_id,w.edition_id,amount,coin,words,stamp,stamp+interval '30 days') returning * into l;
 else
  -- Only what a reader would see otherwise closes the offers. Saving it as it was only gives it its days again.
  if (l.amount_minor,l.currency,l.note) is distinct from (amount,coin,words)
   or not exists(select 1 from member_internal.wine_now(l.wine_id,l.edition_id) n where n.wine_id=w.wine_id and n.edition_id is not distinct from w.edition_id) then
   perform member_internal.close_offers(l.listing_id,false,null);
   l.version:=l.version+1;
  end if;
  update public.listings x set wine_id=w.wine_id,edition_id=w.edition_id,amount_minor=amount,currency=coin,note=words,version=l.version,expires_at=stamp+interval '30 days'
   where x.listing_id=l.listing_id returning * into l;
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,about||jsonb_build_object('listingId',l.listing_id,'listingVersion',l.version,'expiresAt',member_internal.moment(l.expires_at)));end $$;
-- Ending one goes by the caller's own row alone, and by the agreement that the seller saw. Listing it again shows it to everyone, so that asks everything.
create function public.end_listing(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;what text:=coalesce(p_command->>'outcome','reopen');stands text;
begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['end_listing','reopen_listing']);if b.prior is not null then return b.prior;end if;mine:=b.mine;perform member_internal.market_hold(mine,mine.member_id);
 if what='reopen' then perform member_internal.assert_can_act(mine.actor_id,'listing','listing');end if;
 select * into l from public.listings x where x.listing_id=(p_command->>'listingId')::uuid and x.seller_id=mine.member_id for update;
 if not found or (what='reopen' and not member_internal.listing_opens(mine.actor_id,l,false)) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 stands:=member_internal.listing_state(l);
 if stands='ended' or (what<>'taken_down' and stands<>'agreed') or (what='reopen' and l.bottle_gone)
  or (select o.offer_id from public.listing_offers o where o.listing_id=l.listing_id and o.state='accepted') is distinct from (p_command->>'acceptedOfferId')::uuid then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
 if what<>'finished' then perform member_internal.close_offers(l.listing_id,true,null);end if;
 if what<>'reopen' then update public.listings x set outcome=what,ended_at=clock_timestamp() where x.listing_id=l.listing_id;end if;
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('listingId',l.listing_id));end $$;
create function public.send_enquiry(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;l public.listings%rowtype;them public.member_profiles%rowtype;made uuid;begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['enquire']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;
 select p.* into them from public.listings x join public.member_profiles p on p.member_id=x.seller_id where x.listing_id=(p_command->>'listingId')::uuid
  and (p.member_id=mine.member_id or (member_internal.listing_opens(mine.actor_id,x,false) and member_internal.can_contact(mine.actor_id,p.actor_id)));perform member_internal.market_hold(mine,coalesce(them.member_id,mine.member_id));
 perform member_internal.assert_can_act(mine.actor_id,'enquiry','listing_enquiry');if them.member_id is null then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select * into l from public.listings x where x.listing_id=(p_command->>'listingId')::uuid for update;
 if not found or not member_internal.listing_opens(mine.actor_id,l,false) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if l.seller_id=mine.member_id then raise exception using errcode='22023',message='MARKET_SELF';end if;
 if not member_internal.can_contact(mine.actor_id,them.actor_id) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if exists(select 1 from public.listing_enquiries q where q.listing_id=l.listing_id and q.buyer_id=mine.member_id) then raise exception using errcode='PT409',message='MARKET_ENQUIRED';end if;
 if member_internal.name_wine(l.wine_id,l.edition_id) is null then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
 insert into public.listing_enquiries(listing_id,buyer_id,words) values(l.listing_id,mine.member_id,p_command->>'words') returning enquiry_id into made;
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('listingId',l.listing_id,'enquiryId',made));end $$;
-- The seller's yes to a chat, whatever became of the listing.
create function public.answer_enquiry(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;q public.listing_enquiries%rowtype;them public.member_profiles%rowtype;begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['answer_enquiry']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;
 select x.* into q from public.listing_enquiries x join public.listings l on l.listing_id=x.listing_id where x.enquiry_id=(p_command->>'enquiryId')::uuid and l.seller_id=mine.member_id;
 select * into them from public.member_profiles p where p.member_id=q.buyer_id and member_internal.enquiry_opens(mine.actor_id,q,false) and member_internal.can_contact(mine.actor_id,p.actor_id);
 perform member_internal.market_hold(mine,coalesce(them.member_id,mine.member_id));perform member_internal.assert_can_act(mine.actor_id,'answer','listing_enquiry');if them.member_id is null then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 perform 1 from public.listings l where l.listing_id=q.listing_id for update;
 select * into q from public.listing_enquiries x where x.enquiry_id=q.enquiry_id;
 if not found or not member_internal.enquiry_opens(mine.actor_id,q,false) or not member_internal.can_contact(mine.actor_id,them.actor_id) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if q.chat_id is null then
  q.chat_id:=member_internal.open_chat(mine,q.buyer_id);
  update public.listing_enquiries x set chat_id=q.chat_id where x.enquiry_id=q.enquiry_id;
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('enquiryId',q.enquiry_id,'chatId',q.chat_id));end $$;
create function public.make_offer(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;q public.listing_enquiries%rowtype;l public.listings%rowtype;them public.member_profiles%rowtype;made uuid;
begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['make_offer']);if b.prior is not null then return b.prior;end if;mine:=b.mine;
 select * into q from public.listing_enquiries x where x.enquiry_id=(p_command->>'enquiryId')::uuid and x.buyer_id=mine.member_id;
 select p.* into them from public.listings x join public.member_profiles p on p.member_id=x.seller_id where x.listing_id=q.listing_id
  and member_internal.enquiry_opens(mine.actor_id,q,false) and member_internal.listing_opens(mine.actor_id,x,false) and member_internal.can_contact(mine.actor_id,p.actor_id);perform member_internal.market_hold(mine,coalesce(them.member_id,mine.member_id));
 perform member_internal.assert_can_act(mine.actor_id,'offer','listing_enquiry');if them.member_id is null then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select * into l from public.listings x where x.listing_id=q.listing_id for update;
 if not found or not member_internal.enquiry_opens(mine.actor_id,q,false) or not member_internal.listing_opens(mine.actor_id,l,false) or not member_internal.can_contact(mine.actor_id,them.actor_id) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if member_internal.listing_state(l)<>'open' or member_internal.name_wine(l.wine_id,l.edition_id) is null then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
 if l.version::text<>p_command->>'seenVersion' then raise exception using errcode='PT409',message='MARKET_LISTING_CHANGED';end if;
 if p_command->>'terms'<>member_internal.market_terms() then raise exception using errcode='PT409',message='MARKET_TERMS_CHANGED';end if;
 if l.currency<>p_command->'price'->>'currency' then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 update public.listing_offers o set state='withdrawn',settled_at=greatest(clock_timestamp(),o.made_at) where o.enquiry_id=q.enquiry_id and o.state='waiting';
 insert into public.listing_offers(enquiry_id,listing_id,amount_minor,currency,buyer_terms)
  values(q.enquiry_id,l.listing_id,(p_command->'price'->>'amountMinor')::bigint,p_command->'price'->>'currency',p_command->>'terms') returning offer_id into made;
 return member_internal.market_done(mine,p_operation_key,p_command,jsonb_build_object('enquiryId',q.enquiry_id,'offerId',made));end $$;
-- The buyer takes an offer back, or the seller says no: by the caller's own row alone. The seller says yes: that asks everything, closes
-- the other offers and opens the chat. Two that are accepted at once meet at the listing, and the second finds its offer closed.
create function public.settle_offer(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$ declare b record;mine public.member_profiles%rowtype;o public.listing_offers%rowtype;q public.listing_enquiries%rowtype;l public.listings%rowtype;what text:=p_command->>'kind';
 them public.member_profiles%rowtype;about jsonb;
begin select * into b from member_internal.market_begin(p_operation_key,p_command,array['withdraw_offer','accept_offer','decline_offer']);
 if b.prior is not null then return b.prior;end if;mine:=b.mine;
 select x.* into o from public.listing_offers x join public.listing_enquiries e on e.enquiry_id=x.enquiry_id join public.listings s on s.listing_id=x.listing_id
  where x.offer_id=(p_command->>'offerId')::uuid and mine.member_id=case when what='withdraw_offer' then e.buyer_id else s.seller_id end;
 select * into q from public.listing_enquiries x where x.enquiry_id=o.enquiry_id;
 if what='accept_offer' then
  select p.* into them from public.member_profiles p join public.listings s on s.listing_id=o.listing_id where p.member_id=q.buyer_id
   and member_internal.enquiry_opens(mine.actor_id,q,false) and member_internal.listing_opens(mine.actor_id,s,false) and member_internal.can_contact(mine.actor_id,p.actor_id);
  perform member_internal.market_hold(mine,coalesce(them.member_id,mine.member_id));perform member_internal.assert_can_act(mine.actor_id,'answer','listing_enquiry');
  if them.member_id is null then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 else perform member_internal.market_hold(mine,mine.member_id);end if;
 select * into l from public.listings x where x.listing_id=o.listing_id for update;
 if not found then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select * into o from public.listing_offers x where x.offer_id=o.offer_id;
 select * into q from public.listing_enquiries x where x.enquiry_id=o.enquiry_id;
 if what='accept_offer' and not (member_internal.enquiry_opens(mine.actor_id,q,false) and member_internal.listing_opens(mine.actor_id,l,false) and member_internal.can_contact(mine.actor_id,them.actor_id)) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if o.state<>'waiting' and not (what='withdraw_offer' and o.state='accepted' and l.outcome is null) then raise exception using errcode='PT409',message='MARKET_OFFER_GONE';end if;
 if what='accept_offer' then
  if member_internal.listing_state(l)<>'open' or member_internal.name_wine(l.wine_id,l.edition_id) is null then raise exception using errcode='PT409',message='MARKET_NOT_NOW';end if;
  if p_command->>'terms'<>member_internal.market_terms() then raise exception using errcode='PT409',message='MARKET_TERMS_CHANGED';end if;
 end if;
 update public.listing_offers x set state=case what when 'accept_offer' then 'accepted' when 'decline_offer' then 'declined' else 'withdrawn' end,
  settled_at=greatest(clock_timestamp(),x.made_at),seller_terms=coalesce(p_command->>'terms',x.seller_terms) where x.offer_id=o.offer_id;
 about:=jsonb_build_object('offerId',o.offer_id);
 if what='accept_offer' then
  perform member_internal.close_offers(l.listing_id,false,null);
  q.chat_id:=member_internal.open_chat(mine,q.buyer_id);
  update public.listing_enquiries x set chat_id=q.chat_id where x.enquiry_id=q.enquiry_id;
  about:=about||jsonb_build_object('chatId',q.chat_id);
 end if;
 return member_internal.market_done(mine,p_operation_key,p_command,about);end $$;
create function member_internal.listing_card(l public.listings) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('listingId',l.listing_id,'sizeMl',l.size_ml,'price',member_internal.market_price(l.amount_minor,l.currency),'wine',member_internal.name_wine(l.wine_id,l.edition_id),
  'seller',member_internal.person(l.seller_id),'state',member_internal.listing_state(l),'listedAt',member_internal.moment(l.listed_at),'expiresAt',member_internal.moment(l.expires_at),'bottleGone',l.bottle_gone) $$;
-- For the seller alone. The counts are those of the enquiries that open for them, so both are 0 without a current age answer.
create function member_internal.listing_own(p_mine public.member_profiles,l public.listings) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('bottleId',l.bottle_id,'hidden',member_internal.is_hidden('listing',l.listing_id),'outcome',l.outcome,'enquiries',count(*),
  'acceptedOfferId',(select a.offer_id from public.listing_offers a where a.listing_id=l.listing_id and a.state='accepted'),
  'waitingOffers',count(*) filter(where exists(select 1 from public.listing_offers o where o.enquiry_id=q.enquiry_id and o.state='waiting')))
 from public.listing_enquiries q where q.listing_id=l.listing_id and member_internal.enquiry_opens(p_mine.actor_id,q,false) $$;
create function member_internal.enquiry_row(p_mine public.member_profiles,q public.listing_enquiries) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('enquiryId',q.enquiry_id,'listingId',q.listing_id,'side',case when q.buyer_id=p_mine.member_id then 'buying' else 'selling' end,
  'listing',(select member_internal.listing_card(l) from public.listings l where l.listing_id=q.listing_id and member_internal.listing_opens(p_mine.actor_id,l,false)),
  'buyer',member_internal.person(q.buyer_id),'hidden',h.hidden,'words',case when not h.hidden then q.words end,'askedAt',member_internal.moment(q.asked_at),'chatId',q.chat_id,
  'offer',(select jsonb_build_object('offerId',o.offer_id,'price',member_internal.market_price(o.amount_minor,o.currency),'state',o.state,'madeAt',member_internal.moment(o.made_at),
    'settledAt',member_internal.moment(o.settled_at),'wineChanged',false) from public.listing_offers o where o.enquiry_id=q.enquiry_id order by o.made_at desc,o.offer_id desc limit 1))
 from (select member_internal.is_hidden('listing_enquiry',q.enquiry_id) hidden) h $$;
create function member_internal.assert_age(p_mine public.member_profiles) returns void language plpgsql stable security definer set search_path='' as $$
begin if not (member_internal.standing(p_mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;end $$;
create function public.read_listings(p_wine uuid,p_seller uuid,p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;pages uuid[]:=case when p_wine is not null then member_internal.wine_ids(p_wine) end;answer jsonb;
begin select * into mark from member_internal.page_after('MARKET',p_after);
 perform member_internal.assert_age(mine);
 with found as materialized (select l,l.listed_at,l.listing_id from public.listings l join public.member_profiles a on a.member_id=l.seller_id
   where l.outcome is null and l.listed_at<=mark.at and (l.listed_at<mark.at or l.listing_id>mark.id) and (pages is null or l.wine_id=any(pages))
    and case when p_seller is null then not member_internal.has_muted(mine.actor_id,a.actor_id) else l.seller_id=p_seller end
    and member_internal.listing_state(l)='open' and member_internal.listing_opens(mine.actor_id,l,false) and exists(select 1 from member_internal.wine_now(l.wine_id,l.edition_id))
   order by l.listed_at desc,l.listing_id limit 51),
  page as (select * from found f order by f.listed_at desc,f.listing_id limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.listing_card(p.l) order by p.listed_at desc,p.listing_id),'[]') from page p),
  'next',case when (select count(*) from found)>50 then (select member_internal.page_mark(p.listed_at,p.listing_id) from page p order by p.listed_at,p.listing_id desc limit 1) end) into answer;
 return member_internal.safety_answer('browse',answer);end $$;
create function public.read_my_listings(p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;answer jsonb;
begin select * into mark from member_internal.page_after('MARKET',p_after);
 with found as materialized (select l,l.listed_at,l.listing_id from public.listings l where l.seller_id=mine.member_id and l.listed_at<=mark.at and (l.listed_at<mark.at or l.listing_id>mark.id)
   order by l.listed_at desc,l.listing_id limit 51),
  page as (select * from found f order by f.listed_at desc,f.listing_id limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.listing_card(p.l)||jsonb_build_object('own',member_internal.listing_own(mine,p.l)) order by p.listed_at desc,p.listing_id),'[]') from page p),
  'next',case when (select count(*) from found)>50 then (select member_internal.page_mark(p.listed_at,p.listing_id) from page p order by p.listed_at,p.listing_id desc limit 1) end) into answer;
 return member_internal.safety_answer('mine',answer);end $$;
create function public.read_listing(p_listing uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();l public.listings%rowtype;own boolean;keeps boolean;asked uuid;
begin if p_listing is null then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 select * into l from public.listings x where x.listing_id=p_listing;
 own:=coalesce(l.seller_id=mine.member_id,false);
 if not own then perform member_internal.assert_age(mine);end if;
 if l.listing_id is null or not member_internal.listing_opens(mine.actor_id,l,false) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 select q.enquiry_id into asked from public.listing_enquiries q where q.listing_id=l.listing_id and q.buyer_id=mine.member_id and q.deleted_at is null;
 keeps:=own or l.outcome is null or exists(select 1 from public.listing_offers o where o.enquiry_id=asked and o.state='accepted');
 return member_internal.safety_answer('listing',member_internal.listing_card(l)||jsonb_build_object('listingVersion',l.version,'note',case when keeps then l.note end,'history','[]'::jsonb,
  'own',case when own then member_internal.listing_own(mine,l)||jsonb_build_object('historyIds','[]'::jsonb) end,'enquiryId',asked));
end $$;
create function public.read_enquiries(p_side text,p_listing uuid,p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;answer jsonb;
begin if coalesce(p_side not in ('buying','selling'),true) then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 select * into mark from member_internal.page_after('MARKET',p_after);
 if p_side='selling' then perform member_internal.assert_age(mine);end if;
 with found as materialized (select q,q.asked_at,q.enquiry_id from public.listing_enquiries q join public.listings l on l.listing_id=q.listing_id join public.member_profiles b on b.member_id=q.buyer_id
   where q.asked_at<=mark.at and (q.asked_at<mark.at or q.enquiry_id>mark.id) and (p_listing is null or q.listing_id=p_listing)
    and case when p_side='buying' then q.buyer_id=mine.member_id else l.seller_id=mine.member_id and (p_listing is not null or not member_internal.has_muted(mine.actor_id,b.actor_id))
     and member_internal.enquiry_opens(mine.actor_id,q,false) end order by q.asked_at desc,q.enquiry_id limit 51),
  page as (select * from found f order by f.asked_at desc,f.enquiry_id limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.enquiry_row(mine,p.q) order by p.asked_at desc,p.enquiry_id),'[]') from page p),
  'next',case when (select count(*) from found)>50 then (select member_internal.page_mark(p.asked_at,p.enquiry_id) from page p order by p.asked_at,p.enquiry_id desc limit 1) end) into answer;
 return member_internal.safety_answer('enquiries',answer);end $$;
create function public.read_enquiry(p_enquiry uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();q public.listing_enquiries%rowtype;
begin if p_enquiry is null then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 select * into q from public.listing_enquiries x where x.enquiry_id=p_enquiry;
 if q.buyer_id is distinct from mine.member_id then perform member_internal.assert_age(mine);end if;
 if q.enquiry_id is null or not member_internal.enquiry_opens(mine.actor_id,q,false) then raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 return member_internal.safety_answer('enquiry',member_internal.enquiry_row(mine,q));end $$;
-- What one of the reader's own bottles would be listed as. The first of the states that holds, in the order create_listing asks.
create function public.read_bottle_to_list(p_bottle uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();w record;listing uuid;named jsonb;
begin if p_bottle is null then raise exception using errcode='22023',message='MARKET_REQUEST_INVALID';end if;
 if not exists(select 1 from public.surface_switches s where s.kind='listing' and s.is_on) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 select * into w from member_internal.own_bottle(mine.actor_id,p_bottle);
 if not found then perform member_internal.assert_age(mine);raise exception using errcode='42501',message='MARKET_NOT_FOUND';end if;
 if w.sealed then select l.listing_id into listing from public.listings l where l.bottle_id=p_bottle and l.outcome is null;end if;
 named:=member_internal.name_wine(w.wine_id,w.edition_id);
 return member_internal.safety_answer('bottle',jsonb_build_object('bottleId',p_bottle,'sizeMl',w.size_ml,'wine',named,'vintageMissing',named is not null and named->'vintage'='null' and w.dated,
  'state',case when not w.sealed then 'bottle_gone' when listing is not null then 'listed' when named is null then 'wine_needed' else 'ready' end,'listingId',listing));
end $$;

alter table public.listings enable row level security;alter table public.listing_enquiries enable row level security;alter table public.listing_offers enable row level security;
revoke all on public.listings,public.listing_enquiries,public.listing_offers from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.save_listing(uuid,jsonb),public.end_listing(uuid,jsonb),public.send_enquiry(uuid,jsonb),public.answer_enquiry(uuid,jsonb),public.make_offer(uuid,jsonb),public.settle_offer(uuid,jsonb),
 public.read_listings(uuid,uuid,text),public.read_listing(uuid),public.read_my_listings(text),public.read_enquiries(text,uuid,text),public.read_enquiry(uuid),public.read_bottle_to_list(uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.save_listing(uuid,jsonb),public.end_listing(uuid,jsonb),public.send_enquiry(uuid,jsonb),public.answer_enquiry(uuid,jsonb),public.make_offer(uuid,jsonb),public.settle_offer(uuid,jsonb),
 public.read_listings(uuid,uuid,text),public.read_listing(uuid),public.read_my_listings(text),public.read_enquiries(text,uuid,text),public.read_enquiry(uuid),public.read_bottle_to_list(uuid)
 to authenticated;
notify pgrst,'reload schema';
