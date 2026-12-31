-- 0222: what members think of a wine, and what they paid for it. The contract is src/domains/pilot/reviews/port.ts. Additive: three tables, one
-- trigger on member_profiles, four functions. Replaces the four functions that know each kind, which 0220 keeps as item_facts_but_pages
-- and so on: they learn `wine_review` and `wine_price`. Not here yet: ratings from outside Terroir, and reviews in a wine's story.
-- Requires 0220.
--
-- A REVIEW is one member's, about one page and one of its vintages, or about none. A change keeps the version before it, for its writer alone.
-- After a merge one person can have two for one vintage: reviews_now answers the one that was written or changed last, and everything asks it.
-- WHO READS A REVIEW goes by its audience, as for a post. THE RATING is the same for every reader: wine_rating says what counts.
-- A PRICE names nobody to a reader, only to a moderator, because a shop and a day tell where somebody was. So a block changes nothing for it.
-- TAKEN BACK, or by a profile that closes, a review and a price lose their words and numbers. The row stays, for a report that names it.
-- LOCKS: the account, one's own profile, the review or the price (lock_item), the person (assert_can_act).
--
-- Refusals (SQLSTATE, message): 22023 REVIEWS_REQUEST_INVALID, 23505 REVIEWS_KEY_CONFLICT, 42501 REVIEWS_NOT_FOUND and REVIEWS_WINE_NOT_FOUND,
-- and those of 0199 to 0206.
do $$begin
 if to_regprocedure('member_internal.item_facts_but_pages(text,uuid)') is null then
  raise exception using errcode='55000',message='WINE_REVIEWS_REQUIRES_0220';end if;
end $$;

-- A person's words, trimmed as the port sends them.
create function member_internal.review_words_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(member_internal.words_ok(p,2000) and p !~ '^[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]|[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$',false) $$;

create table public.wine_reviews (
 review_id uuid primary key default gen_random_uuid(),
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 -- As they were when it was written. That page may have been merged since.
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 edition_id uuid references public.wine_page_editions(edition_id) on delete restrict,
 audience text not null check(audience in ('everyone','members','followers','only_me')),
 half_stars smallint check(half_stars between 2 and 10),
 text text check(text is null or member_internal.review_words_ok(text)),
 version integer not null default 1 check(version>=1),
 written_at timestamptz not null default clock_timestamp(),
 changed_at timestamptz check(changed_at>=written_at),
 deleted_at timestamptz,
 check((deleted_at is null)=(half_stars is not null)),
 check(deleted_at is null or text is null)
);
create unique index wine_reviews_one_idx on public.wine_reviews(member_id,wine_id,edition_id) nulls not distinct where deleted_at is null;
create index wine_reviews_wine_idx on public.wine_reviews(wine_id) where deleted_at is null;
create index wine_reviews_edition_idx on public.wine_reviews(edition_id);
-- The versions that a change replaced.
create table public.wine_review_versions (
 review_id uuid not null references public.wine_reviews(review_id) on delete restrict,
 version integer not null check(version>=1),
 half_stars smallint not null check(half_stars between 2 and 10),
 text text check(text is null or member_internal.review_words_ok(text)),
 written_at timestamptz not null,
 primary key(review_id,version)
);
create table public.wine_prices (
 price_id uuid primary key default gen_random_uuid(),
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 edition_id uuid references public.wine_page_editions(edition_id) on delete restrict,
 -- Whole minor units, for one bottle of 750 ml.
 amount_minor bigint check(amount_minor between 1 and 999999999999),
 currency text check(currency in ('USD','EUR','GBP','CAD','AUD','JPY','KWD')),
 shop text check(shop is null or member_internal.wine_text_ok(shop,120)),
 seen_on date check(seen_on between '2000-01-01' and '2099-12-31'),
 added_at timestamptz not null default clock_timestamp(),
 deleted_at timestamptz,
 check((deleted_at is null and num_nulls(amount_minor,currency,shop,seen_on)=0) or (deleted_at is not null and num_nonnulls(amount_minor,currency,shop,seen_on)=0))
);
create index wine_prices_wine_idx on public.wine_prices(wine_id) where deleted_at is null;
create index wine_prices_edition_idx on public.wine_prices(edition_id);
create index wine_prices_member_idx on public.wine_prices(member_id);

insert into public.surface_switches(kind,is_on) values('wine_review',false),('wine_price',false);
insert into public.write_allowances(action,hourly) values('review',30),('price',30);

-- Whether a review is open to somebody, whatever became of it, by the rule of post_opens (0213). A report looks past what the writer can cause.
create function member_internal.review_opens(p_viewer uuid,r public.wine_reviews,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.is_hidden('wine_review',r.review_id) and (coalesce(a.actor_id=p_viewer and s.joined,false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or not s.joined))
   and (r.audience='everyone' or (v.joined and v.age_confirmed and (r.audience='members'
    or (r.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes')))))))
  from public.member_profiles a cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where a.member_id=r.member_id),false) $$;
-- A price is open to everyone alike, its writer too. A no for some would tell who wrote it.
create function member_internal.price_opens(c public.wine_prices,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select not member_internal.is_hidden('wine_price',c.price_id) and (p_report or coalesce((select s.joined and not s.consent_withdrawn from member_internal.standing(c.member_id) s),false)) $$;
-- "Clos Exemple Cuvée 2019", for a moderator. Null once the page is hidden.
create function member_internal.wine_line(p_wine_id uuid,p_edition_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select nullif(concat_ws(' ',n.w->>'producer',n.w->>'name',replace(n.w->>'vintage','non_vintage','non-vintage')),'') from (select member_internal.name_wine(p_wine_id,p_edition_id) w) n $$;

-- As 0220 keeps it, with the two kinds.
create or replace function member_internal.item_facts_but_pages(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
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
 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where p_kind='listing_enquiry' and q.enquiry_id=p_item
 union all
 select a.member_id,a.actor_id,false,r.deleted_at is not null,r.written_at,
  case when r.deleted_at is null then concat_ws(E'\n',member_internal.wine_line(r.wine_id,r.edition_id),(r.half_stars*0.5)::numeric(2,1)||' of 5 stars',r.text) else '' end,'[]'::jsonb
 from public.wine_reviews r join public.member_profiles a on a.member_id=r.member_id where p_kind='wine_review' and r.review_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.added_at,
  case when c.deleted_at is null then concat_ws(E'\n',member_internal.wine_line(c.wine_id,c.edition_id),member_internal.price_words(c.amount_minor,c.currency),c.shop,c.seen_on::text) else '' end,'[]'::jsonb
 from public.wine_prices c join public.member_profiles a on a.member_id=c.member_id where p_kind='wine_price' and c.price_id=p_item $$;
-- As 0220 keeps it, with the two kinds.
create or replace function member_internal.can_see_but_pages(p_viewer uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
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
 if p_kind='wine_review' then return coalesce((select member_internal.review_opens(p_viewer,r,false) from public.wine_reviews r where r.review_id=p_item and r.deleted_at is null),false);end if;
 if p_kind='wine_price' then return coalesce((select member_internal.price_opens(c,false) from public.wine_prices c where c.price_id=p_item and c.deleted_at is null),false);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end $$;
-- As 0220 keeps it, with the two kinds.
create or replace function member_internal.could_open_but_pages(p_actor uuid,p_kind text,p_item uuid) returns boolean language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item) when 'lesson' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false)
  when 'message' then member_internal.message_opens(p_actor,p_item,true)
  when 'listing' then coalesce((select member_internal.listing_opens(p_actor,l,true) from public.listings l where l.listing_id=p_item),false)
  when 'listing_enquiry' then coalesce((select member_internal.enquiry_opens(p_actor,q,true) from public.listing_enquiries q where q.enquiry_id=p_item),false)
  when 'wine_review' then coalesce((select member_internal.review_opens(p_actor,r,true) from public.wine_reviews r where r.review_id=p_item),false)
  when 'wine_price' then coalesce((select v.joined and v.age_confirmed and member_internal.price_opens(c,true) from public.wine_prices c cross join member_internal.actor_standing(p_actor) v where c.price_id=p_item),false) else false end $$;
-- As 0220 keeps it, with the two kinds.
create or replace function member_internal.is_party_but_pages(p_actor uuid,p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment','message','lesson','listing','listing_enquiry','wine_review','wine_price'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor)
  or (p_kind='message' and exists(select 1 from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id
   where t.message_id=p_item and p.actor_id=p_actor))
  or (p_kind='lesson' and exists(select 1 from public.lesson_versions v join public.member_profiles a on a.member_id=v.published_by where v.lesson_id=p_item and a.actor_id=p_actor))
  or (p_kind='listing' and exists(select 1 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where q.listing_id=p_item and a.actor_id=p_actor))
  or (p_kind='listing_enquiry' and exists(select 1 from public.listing_enquiries q join public.listings l on l.listing_id=q.listing_id
   join public.member_profiles a on a.member_id=l.seller_id where q.enquiry_id=p_item and a.actor_id=p_actor));end $$;

create function member_internal.end_wine_reviews() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 delete from public.wine_review_versions v using public.wine_reviews r where r.review_id=v.review_id and r.member_id=new.member_id;
 update public.wine_reviews r set half_stars=null,text=null,deleted_at=clock_timestamp() where r.member_id=new.member_id and r.deleted_at is null;
 update public.wine_prices c set amount_minor=null,currency=null,shop=null,seen_on=null,deleted_at=clock_timestamp() where c.member_id=new.member_id and c.deleted_at is null;
 return null;
end $$;
create trigger member_profiles_end_wine_reviews_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_wine_reviews();

-- Has or had a place on a team of a page with the producer's name, under this member id. By the person it would name a former member.
create function member_internal.works_for(p_member uuid,p_wine_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.producer_places s join public.producer_claims c on c.claim_id=s.team_id and c.state in ('accepted','ended')
   join public.producer_pages g on g.page_id=c.page_id
   join public.wine_pages w on w.wine_id=any(member_internal.wine_ids(p_wine_id)) and member_internal.producer_key(w.producer)=g.name_key
  where s.member_id=p_member) $$;

-- The current reviews of a wine, or of a person when p_wine_id is null, under the page and the vintage that stand now. It asks nothing about the reader.
create function member_internal.reviews_now(p_wine_id uuid,p_member uuid) returns table(r public.wine_reviews,wine_id uuid,edition_id uuid,vintage jsonb)
language sql stable security definer set search_path='' as $$
 with found as (
  select x r from public.wine_reviews x where x.wine_id=any(member_internal.wine_ids(p_wine_id)) and x.deleted_at is null and (p_member is null or x.member_id=p_member)
  union all
  select x from public.wine_reviews x where p_wine_id is null and x.member_id=p_member and x.deleted_at is null)
 select distinct on ((f.r).member_id,n.id,(f.r).edition_id is null,e.year) f.r,n.id,b.edition_id,member_internal.wine_vintage(b)
 from found f join public.wine_pages p on p.wine_id=(f.r).wine_id cross join lateral (select coalesce(p.merged_into,p.wine_id) id) n
  left join public.wine_page_editions e on e.edition_id=(f.r).edition_id
  left join public.wine_page_editions b on e.edition_id is not null and b.wine_id=n.id and b.year is not distinct from e.year
 order by (f.r).member_id,n.id,(f.r).edition_id is null,e.year,coalesce((f.r).changed_at,(f.r).written_at) desc,(f.r).review_id desc $$;

-- countsInRating and averageOf of the port. The caller has asked wine_now.
create function member_internal.wine_rating(p_wine_id uuid,p_edition_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('count',count(*),'average',case when count(distinct (n.r).member_id)>=5 then (round(sum((n.r).half_stars)*5.0/count(*))/10)::numeric(2,1) end)
 from member_internal.reviews_now(p_wine_id,null) n cross join lateral member_internal.standing((n.r).member_id) s
 where (p_edition_id is null or n.edition_id=p_edition_id) and (n.r).audience in ('everyone','members') and s.joined and not s.consent_withdrawn
  and not member_internal.is_hidden('wine_review',(n.r).review_id) and not member_internal.works_for((n.r).member_id,p_wine_id) $$;

create function member_internal.prices_now(p_wine_id uuid,p_edition_id uuid) returns table(c public.wine_prices,edition_id uuid,vintage jsonb,year smallint)
language sql stable security definer set search_path='' as $$
 select x,b.edition_id,member_internal.wine_vintage(b),b.year from public.wine_prices x
  left join public.wine_page_editions e on e.edition_id=x.edition_id
  left join public.wine_page_editions b on e.edition_id is not null and b.wine_id=p_wine_id and b.year is not distinct from e.year
 where x.wine_id=any(member_internal.wine_ids(p_wine_id)) and x.deleted_at is null and (p_edition_id is null or b.edition_id=p_edition_id)
  and member_internal.price_opens(x,false) $$;
-- What a range covers: two years back from today.
create function member_internal.price_since() returns date language sql stable set search_path='' as $$ select ((clock_timestamp() at time zone 'UTC')-interval '2 years')::date $$;

create function member_internal.review_view(p_mine uuid,r public.wine_reviews,p_wine_id uuid,p_edition_id uuid,p_vintage jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('reviewId',r.review_id,'editionId',p_edition_id,'vintage',p_vintage,'halfStars',r.half_stars,'text',r.text,'writtenAt',member_internal.moment(r.written_at),
  'changedAt',member_internal.moment(r.changed_at),'byProducer',member_internal.works_for(r.member_id,p_wine_id),'author',member_internal.person(r.member_id),'own',case when r.member_id=p_mine then r.audience end) $$;

create function member_internal.reviews_query_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)<>'object' then false
  when p->'view' in ('"reviews"','"prices"') then p-array['view','wineId','editionId','after']='{}' and member_internal.uuid_ok(p->'wineId') and (not p ? 'editionId' or member_internal.uuid_ok(p->'editionId'))
  when p->'view'='"person"' then p-array['view','memberId','after']='{}' and member_internal.uuid_ok(p->'memberId')
  when p->'view'='"totals"' then p-array['view','wineIds']='{}' and case when jsonb_typeof(p->'wineIds')='array' then jsonb_array_length(p->'wineIds') between 1 and 20
   and (select bool_and(member_internal.uuid_ok(i)) and count(distinct i)=count(*) from jsonb_array_elements(p->'wineIds') i) end
  end and (not p ? 'after' or jsonb_typeof(p->'after')='string'),false) $$;

-- For a member or, without one, for a visitor.
create function member_internal.reviews_view(mine public.member_profiles,p jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=20;now_at record;mark record;answer jsonb;
begin
 if not member_internal.reviews_query_ok(p) then raise exception using errcode='22023',message='REVIEWS_REQUEST_INVALID';end if;
 if p->>'view'='totals' then
  select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('wineId',i.id,'rating',member_internal.wine_rating(n.wine_id,null),
    'prices',(select coalesce(jsonb_agg(jsonb_build_object('currency',g.currency,'low',g.low::text,'high',g.high::text,'count',g.n) order by g.n desc,g.currency),'[]')
      from (select (x.c).currency,min((x.c).amount_minor) low,max((x.c).amount_minor) high,count(*) n from member_internal.prices_now(n.wine_id,null) x
       where (x.c).seen_on>=member_internal.price_since() group by 1) g)) order by i.o),'[]')) into answer
  from jsonb_array_elements_text(p->'wineIds') with ordinality i(id,o) cross join lateral member_internal.wine_now(i.id::uuid,null) n;
  return member_internal.safety_answer('totals',answer);
 end if;
 mark:=member_internal.page_after('REVIEWS',p->>'after');
 if p->>'view'='person' then
  if not member_internal.can_see(mine.actor_id,'member_profile',(p->>'memberId')::uuid) then raise exception using errcode='42501',message='REVIEWS_NOT_FOUND';end if;
  with found as materialized (select x.*,member_internal.name_wine(x.wine_id,x.edition_id) named from
    (select * from member_internal.reviews_now(null,(p->>'memberId')::uuid) n where ((n.r).written_at,(n.r).review_id)<(mark.at,mark.id) order by (n.r).written_at desc,(n.r).review_id desc offset 0) x
    where member_internal.can_see(mine.actor_id,'wine_review',(x.r).review_id) limit most+1),
   page as (select * from found f order by (f.r).written_at desc,(f.r).review_id desc limit most)
  select jsonb_build_object('memberId',p->>'memberId','rows',(select coalesce(jsonb_agg(member_internal.review_view(mine.member_id,g.r,g.wine_id,g.edition_id,g.vintage)||jsonb_build_object('wine',g.named)
     order by (g.r).written_at desc,(g.r).review_id desc),'[]') from page g),
   'next',case when (select count(*) from found)>most then (select member_internal.page_mark((g.r).written_at,(g.r).review_id) from page g order by (g.r).written_at,(g.r).review_id limit 1) end) into answer;
  return member_internal.safety_answer('person',answer);
 end if;
 select n.wine_id,n.edition_id into now_at from member_internal.wine_now((p->>'wineId')::uuid,(p->>'editionId')::uuid) n;
 if not found then raise exception using errcode='42501',message='REVIEWS_WINE_NOT_FOUND';end if;
 if p->>'view'='reviews' then
  with found as materialized (select x.* from
    (select n.* from member_internal.reviews_now(now_at.wine_id,null) n where (now_at.edition_id is null or n.edition_id=now_at.edition_id) and ((n.r).written_at,(n.r).review_id)<(mark.at,mark.id)
      order by (n.r).written_at desc,(n.r).review_id desc offset 0) x
    where member_internal.can_see(mine.actor_id,'wine_review',(x.r).review_id)
     and not exists(select 1 from public.member_profiles a where a.member_id=(x.r).member_id and member_internal.has_muted(mine.actor_id,a.actor_id)) limit most+1),
   page as (select * from found f order by (f.r).written_at desc,(f.r).review_id desc limit most)
  select jsonb_build_object('rating',member_internal.wine_rating(now_at.wine_id,now_at.edition_id),
   'mine',(select member_internal.review_view(mine.member_id,m.r,m.wine_id,m.edition_id,m.vintage)-array['author','own']||jsonb_build_object('audience',(m.r).audience,'hidden',member_internal.is_hidden('wine_review',(m.r).review_id),
      'earlier',(select coalesce(jsonb_agg(jsonb_build_object('halfStars',v.half_stars,'text',v.text,'at',member_internal.moment(v.written_at)) order by v.version desc),'[]')
        from (select * from public.wine_review_versions y where y.review_id=(m.r).review_id order by y.version desc limit 20) v))
     from member_internal.reviews_now(now_at.wine_id,mine.member_id) m where mine.member_id is not null and m.edition_id is not distinct from now_at.edition_id),
   'rows',(select coalesce(jsonb_agg(member_internal.review_view(mine.member_id,g.r,g.wine_id,g.edition_id,g.vintage) order by (g.r).written_at desc,(g.r).review_id desc),'[]') from page g),
   'next',case when (select count(*) from found)>most then (select member_internal.page_mark((g.r).written_at,(g.r).review_id) from page g order by (g.r).written_at,(g.r).review_id limit 1) end) into answer;
 else
  with every as materialized (select * from member_internal.prices_now(now_at.wine_id,now_at.edition_id)),
   ranges as (select x.edition_id,x.vintage,x.year,(x.c).currency,min((x.c).amount_minor) low,max((x.c).amount_minor) high,count(*) n from every x
    where (x.c).seen_on>=member_internal.price_since() group by 1,2,3,4 order by x.year desc nulls last,x.edition_id is null,n desc,4 limit 100),
   found as materialized (select x.*,(x.c).seen_on::timestamp at time zone 'UTC' at,(x.c).price_id id from every x where ((x.c).seen_on::timestamp at time zone 'UTC',(x.c).price_id)<(mark.at,mark.id) order by at desc,id desc limit most+1),
   page as (select * from found f order by f.at desc,f.id desc limit most)
  select jsonb_build_object('ranges',(select coalesce(jsonb_agg(jsonb_build_object('editionId',g.edition_id,'vintage',g.vintage,'currency',g.currency,'low',g.low::text,'high',g.high::text,'count',g.n)
     order by g.year desc nulls last,g.edition_id is null,g.n desc,g.currency),'[]') from ranges g),
   'rows',(select coalesce(jsonb_agg(jsonb_build_object('priceId',g.id,'editionId',g.edition_id,'vintage',g.vintage,'price',member_internal.market_price((g.c).amount_minor,(g.c).currency),
      'shop',(g.c).shop,'seenOn',(g.c).seen_on::text,'own',coalesce((g.c).member_id=mine.member_id,false)) order by g.at desc,g.id desc),'[]') from page g),
   'next',case when (select count(*) from found)>most then (select member_internal.page_mark(g.at,g.id) from page g order by g.at,g.id limit 1) end) into answer;
 end if;
 return member_internal.safety_answer(p->>'view',jsonb_build_object('wineId',now_at.wine_id,'editionId',now_at.edition_id)||answer);
end $$;
-- For the app server only, after it checked the visitor's age.
create function public.public_wine_reviews(p_query jsonb) returns jsonb language sql stable security definer set search_path='' as $$
 select member_internal.reviews_view(null,p_query)||'{"accountId":null}' $$;
create function public.read_wine_reviews(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();
begin
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.reviews_view(mine,p_query);
end $$;

-- The profile is held until the end, so nothing lands on one that closes at this moment.
create function member_internal.hold_profile(p_member uuid) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 perform 1 from public.member_profiles p where p.member_id=p_member and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
end $$;

create function public.write_wine_review(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;act text;w record;held public.wine_reviews%rowtype;item uuid;did boolean:=false;stars smallint;words text:=p_command->>'text';
begin
 act:=case when p_command->'kind'='"write_review"' and member_internal.keys_are(p_command,array['kind','wineId','editionId','halfStars','text','audience']) and member_internal.uuid_ok(p_command->'wineId')
   and (p_command->'editionId'='null' or member_internal.uuid_ok(p_command->'editionId')) and (p_command->'halfStars')::text ~ '^([2-9]|10)$'
   and (p_command->'text'='null' or (jsonb_typeof(p_command->'text')='string' and member_internal.review_words_ok(words))) and p_command->'audience' in ('"everyone"','"members"','"followers"','"only_me"') then 'review_write'
  when p_command->'kind'='"delete_review"' and member_internal.keys_are(p_command,array['kind','reviewId']) and member_internal.uuid_ok(p_command->'reviewId') then 'review_delete' end;
 if p_operation_key is null or act is null or act not in ('review_write','review_delete') then raise exception using errcode='22023',message='REVIEWS_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('REVIEWS',mine.actor_id,act,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 perform member_internal.hold_profile(mine.member_id);
 if act='review_write' then
  -- Only this person writes their reviews, and the account is held, so this one stays the current one.
  select (n.r).* into held from member_internal.reviews_now((p_command->>'wineId')::uuid,mine.member_id) n
   where (p_command->'editionId'='null' and (n.r).edition_id is null) or (n.r).edition_id=any(member_internal.wine_edition_ids((p_command->>'editionId')::uuid));
  if held.review_id is not null then perform member_internal.lock_item('wine_review',held.review_id);end if;
  perform member_internal.assert_can_act(mine.actor_id,'review','wine_review');
  select n.wine_id,n.edition_id into w from member_internal.wine_now((p_command->>'wineId')::uuid,(p_command->>'editionId')::uuid) n;
  if not found then raise exception using errcode='42501',message='REVIEWS_WINE_NOT_FOUND';end if;
  stars:=(p_command->>'halfStars')::smallint;item:=held.review_id;
  if item is null then
   insert into public.wine_reviews(member_id,wine_id,edition_id,audience,half_stars,text) values(mine.member_id,w.wine_id,w.edition_id,p_command->>'audience',stars,words) returning review_id into item;
   did:=true;
  elsif (held.half_stars,held.text) is distinct from (stars,words) then
   insert into public.wine_review_versions(review_id,version,half_stars,text,written_at) values(item,held.version,held.half_stars,held.text,coalesce(held.changed_at,held.written_at));
   update public.wine_reviews r set half_stars=stars,text=words,audience=p_command->>'audience',version=r.version+1,changed_at=greatest(clock_timestamp(),r.written_at) where r.review_id=item;
   did:=true;
  elsif held.audience<>p_command->>'audience' then
   -- Other readers and the same words: no new version.
   update public.wine_reviews r set audience=p_command->>'audience' where r.review_id=item;
   did:=true;
  end if;
 else
  item:=(p_command->>'reviewId')::uuid;
  select * into held from public.wine_reviews r where r.review_id=item and r.member_id=mine.member_id;
  if not found then raise exception using errcode='42501',message='REVIEWS_NOT_FOUND';end if;
  -- With those that a merge set aside for the same vintage, or an older one would come back.
  if held.deleted_at is null then
   for held in select r.* from public.wine_reviews r where r.member_id=mine.member_id and r.deleted_at is null and r.wine_id=any(member_internal.wine_ids(held.wine_id))
     and ((held.edition_id is null and r.edition_id is null) or r.edition_id=any(member_internal.wine_edition_ids(held.edition_id))) order by r.review_id loop
    perform member_internal.lock_item('wine_review',held.review_id);
    delete from public.wine_review_versions v where v.review_id=held.review_id;
    update public.wine_reviews r set half_stars=null,text=null,deleted_at=clock_timestamp() where r.review_id=held.review_id;
   end loop;
   did:=true;
  end if;
 end if;
 return member_internal.remember(mine.actor_id,act,p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',p_command->>'kind','reviewId',item,
  'outcome',case when did then 'done' else 'unchanged' end));
end $$;

create function public.write_wine_price(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;act text;w record;item uuid;day date;did boolean:=true;
begin
 act:=case when p_command->'kind'='"add_price"' and member_internal.keys_are(p_command,array['kind','wineId','editionId','price','shop','seenOn']) and member_internal.uuid_ok(p_command->'wineId')
   and (p_command->'editionId'='null' or member_internal.uuid_ok(p_command->'editionId')) and member_internal.market_price_ok(p_command->'price')
   and jsonb_typeof(p_command->'shop')='string' and member_internal.wine_text_ok(p_command->>'shop',120) and (p_command->'seenOn')::text ~ '^"20\d\d-\d\d-\d\d"$' then 'price_add'
  when p_command->'kind'='"delete_price"' and member_internal.keys_are(p_command,array['kind','priceId']) and member_internal.uuid_ok(p_command->'priceId') then 'price_delete' end;
 if act='price_add' then
  begin day:=(p_command->>'seenOn')::date;exception when data_exception then act:=null;end;
  -- A day begins fourteen hours earlier in the east than in UTC.
  if day>((clock_timestamp()+interval '14 hours') at time zone 'UTC')::date then act:=null;end if;
 end if;
 if p_operation_key is null or act is null or act not in ('price_add','price_delete') then raise exception using errcode='22023',message='REVIEWS_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('REVIEWS',mine.actor_id,act,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 perform member_internal.hold_profile(mine.member_id);
 if act='price_add' then
  perform member_internal.assert_can_act(mine.actor_id,'price','wine_price');
  select n.wine_id,n.edition_id into w from member_internal.wine_now((p_command->>'wineId')::uuid,(p_command->>'editionId')::uuid) n;
  if not found then raise exception using errcode='42501',message='REVIEWS_WINE_NOT_FOUND';end if;
  insert into public.wine_prices(member_id,wine_id,edition_id,amount_minor,currency,shop,seen_on)
   values(mine.member_id,w.wine_id,w.edition_id,(p_command#>>'{price,amountMinor}')::bigint,p_command#>>'{price,currency}',p_command->>'shop',day) returning price_id into item;
 else
  item:=(p_command->>'priceId')::uuid;
  if not exists(select 1 from public.wine_prices c where c.price_id=item and c.member_id=mine.member_id) then raise exception using errcode='42501',message='REVIEWS_NOT_FOUND';end if;
  perform member_internal.lock_item('wine_price',item);
  update public.wine_prices c set amount_minor=null,currency=null,shop=null,seen_on=null,deleted_at=clock_timestamp() where c.price_id=item and c.deleted_at is null;
  did:=found;
 end if;
 return member_internal.remember(mine.actor_id,act,p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',p_command->>'kind','priceId',item,
  'outcome',case when did then 'done' else 'unchanged' end));
end $$;

alter table public.wine_reviews enable row level security;
alter table public.wine_review_versions enable row level security;
alter table public.wine_prices enable row level security;
revoke all on public.wine_reviews,public.wine_review_versions,public.wine_prices from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.write_wine_review(uuid,jsonb),public.write_wine_price(uuid,jsonb),public.read_wine_reviews(jsonb),public.public_wine_reviews(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.write_wine_review(uuid,jsonb),public.write_wine_price(uuid,jsonb),public.read_wine_reviews(jsonb) to authenticated;
grant execute on function public.public_wine_reviews(jsonb) to service_role;
notify pgrst,'reload schema';
