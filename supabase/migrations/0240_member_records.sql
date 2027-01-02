-- 0240: a member's own words and bottles, for a copy of their data. The contracts are the view "records" of src/domains/pilot/feed/port.ts,
-- of reviews/port.ts and of bottles/port.ts. Three functions that read. No table, no row, no right of anybody else. Additive. Requires 0239.
--
-- read_feed_records: every post, every comment and every wine that the member follows (0218), newest first, fifty a page. A post that they
-- wrote for a producer's page is theirs here too, also after they left the team, and after they left Terroir and joined again: it is the one
-- thing here that stays when its writer's profile closes. Likes and follows of a producer's page have no table yet: the migrations that make
-- those tables add their lines here.
--
-- read_wine_review_records: every review, each earlier version of it, and every price, newest first by when the review was first written or the
-- price was added, twenty a page. The versions of a review stand behind it, newest first. So `next` names a version too: a review that is changed
-- between two pages leaves no gap and comes once.
--
-- Both leave out what was deleted, and only that: a manager can delete a page's post that somebody else wrote. What a moderator hid is in, and
-- says so, and so is what a merge set aside, what only they can read, and what stands below a post that they can't open any more. Ids are as they
-- were stored. They ask for an open profile and nothing else: no age, consent or switch, and a suspension closes nothing.
--
-- read_my_bottle_records: every line of every bottle, those that are gone too, by bottle and then in the order of its history, a hundred a page.
-- It asks read_personal_bottle_history (0237) for each bottle, so a line, its place and who may read it are what the bottle's own page has, and a
-- history that isn't whole is a fault here as there. It asks for no profile: an account that never had a collection gets an empty list.
--
-- Refusals:
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED, and for the first two PEOPLE_NOT_JOINED. Always before the others.
--   22023 FEED_REQUEST_INVALID, REVIEWS_REQUEST_INVALID   a place for the next page that isn't a moment and an id, and for reviews a version
--   22023 BOTTLES_REQUEST_INVALID   a place that isn't a line on a bottle of this person, also when its collection was closed since
--   XX000 BOTTLE_HISTORY_INCOMPLETE   a fault in stored data: no page of the copy that reaches this bottle
do $$begin
 if to_regprocedure('public.read_wine_merges(text)') is null then
  raise exception using errcode='55000',message='MEMBER_RECORDS_REQUIRES_0239';end if;
end $$;

create function public.read_feed_records(p_after text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();me uuid:=mine.member_id;every uuid[];most constant integer:=50;mark record;answer jsonb;
begin
 mark:=member_internal.page_after('FEED',p_after);
 every:=array(select p.member_id from public.member_profiles p where p.actor_id=mine.actor_id);
 with found as materialized (
  select x.*,row_number() over(order by x.at desc,x.id desc) n from (
   (select 'post' kind,p.post_id id,p.posted_at at from public.posts p where p.author_member_id=any(every) and p.deleted_at is null and (p.posted_at,p.post_id)<(mark.at,mark.id)
    order by p.posted_at desc,p.post_id desc limit most+1)
   union all
   (select 'comment',c.comment_id,c.written_at from public.comments c where c.author_member_id=me and c.deleted_at is null and (c.written_at,c.comment_id)<(mark.at,mark.id)
    order by c.written_at desc,c.comment_id desc limit most+1)
   union all
   (select 'follow',w.wine_id,w.since from public.wine_watches w where w.member_id=me and (w.since,w.wine_id)<(mark.at,mark.id) order by w.since desc,w.wine_id desc limit most+1)) x
  order by x.at desc,x.id desc limit most+1)
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('kind',f.kind,'at',member_internal.moment(f.at))||case f.kind
   when 'post' then (select jsonb_build_object('postId',p.post_id,'asPage',p.page_id,'audience',p.audience,'text',p.text,'changedAt',member_internal.moment(p.changed_at),'hidden',member_internal.is_hidden('post',p.post_id),
     'photos',(select coalesce(jsonb_agg(jsonb_build_object('mediaId',u.media_id,'description',u.description) order by u.position,u.media_id),'[]') from public.member_media_uses u where u.kind='post' and u.item_id=p.post_id),
     'wines',(select coalesce(jsonb_agg(jsonb_build_object('wineId',i.wine_id,'editionId',i.edition_id) order by i.position),'[]') from public.post_items i where i.post_id=p.post_id)) from public.posts p where p.post_id=f.id)
   when 'comment' then (select jsonb_build_object('commentId',c.comment_id,'postId',c.post_id,'replyTo',c.reply_to,'text',c.text,'hidden',member_internal.is_hidden('comment',c.comment_id)) from public.comments c where c.comment_id=f.id)
   else jsonb_build_object('target',jsonb_build_object('kind','wine_page','id',f.id)) end order by f.n) filter(where f.n<=most),'[]'),
  'next',case when count(*)>most then max(member_internal.page_mark(f.at,f.id)) filter(where f.n=most) end) into answer from found f;
 return member_internal.safety_answer('records',answer);
end $$;

create function public.read_wine_review_records(p_after text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare me uuid:=(member_internal.reader_profile()).member_id;most constant integer:=20;mark record;before integer:=0;answer jsonb;
begin
 if p_after !~ '_[1-9][0-9]{0,8}$' then raise exception using errcode='22023',message='REVIEWS_REQUEST_INVALID';end if;
 mark:=member_internal.page_after('REVIEWS',regexp_replace(p_after,'_[0-9]+$',''));
 if p_after is not null then before:=split_part(p_after,'_',3)::integer;end if;
 -- Each review gives a line of its own, only the one that the page before ended on may have none left. So no more of them than this can be on a page.
 with mine as materialized (select * from public.wine_reviews r where r.member_id=me and r.deleted_at is null and (r.written_at,r.review_id)<=(mark.at,mark.id) order by r.written_at desc,r.review_id desc limit most+2),
 found as materialized (
  select x.*,row_number() over(order by x.at desc,x.id desc,x.version desc) n from (
   select 'review' kind,r.review_id id,r.written_at at,r.version from mine r
   union all
   select 'earlier_version',r.review_id,r.written_at,v.version from mine r join public.wine_review_versions v on v.review_id=r.review_id
   union all
   select 'price',c.price_id,c.added_at,1 from public.wine_prices c where c.member_id=me and c.deleted_at is null) x
  where (x.at,x.id,x.version)<(mark.at,mark.id,before) order by x.at desc,x.id desc,x.version desc limit most+1)
 -- `current`: of two reviews that stand for one vintage since a merge, the one that the others see.
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('kind',f.kind)||case f.kind
   when 'review' then (select jsonb_build_object('reviewId',r.review_id,'wineId',r.wine_id,'editionId',r.edition_id,'wine',member_internal.name_wine(r.wine_id,r.edition_id),'hidden',member_internal.is_hidden('wine_review',r.review_id),
     'halfStars',r.half_stars,'text',r.text,'audience',r.audience,'writtenAt',member_internal.moment(r.written_at),'changedAt',member_internal.moment(r.changed_at),'current',exists(select 1 from member_internal.reviews_now(r.wine_id,me) s where (s.r).review_id=r.review_id)) from public.wine_reviews r where r.review_id=f.id)
   when 'earlier_version' then (select jsonb_build_object('reviewId',v.review_id,'halfStars',v.half_stars,'text',v.text,'at',member_internal.moment(v.written_at)) from public.wine_review_versions v where v.review_id=f.id and v.version=f.version)
   else (select jsonb_build_object('priceId',c.price_id,'wineId',c.wine_id,'editionId',c.edition_id,'wine',member_internal.name_wine(c.wine_id,c.edition_id),'hidden',member_internal.is_hidden('wine_price',c.price_id),
     'price',member_internal.market_price(c.amount_minor,c.currency),'shop',c.shop,'seenOn',c.seen_on,'addedAt',member_internal.moment(c.added_at)) from public.wine_prices c where c.price_id=f.id) end order by f.n) filter(where f.n<=most),'[]'),
  'next',case when count(*)>most then max(member_internal.page_mark(f.at,f.id)||'_'||f.version) filter(where f.n=most) end) into answer from found f;
 return member_internal.safety_answer('records',answer);
end $$;

create function public.read_my_bottle_records(p_after text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid:=member_internal.own_actor();most constant integer:=100;from_bottle uuid;from_entry text;bottle uuid;part jsonb;lines jsonb[]:='{}';more boolean:=false;
begin
 -- A bottle and the line after which to go on. The bottle's own read refuses a line that isn't on it.
 if p_after is not null then
  from_entry:=split_part(p_after,'/',2);
  if p_after ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then from_bottle:=split_part(p_after,'/',1)::uuid;end if;
  if not exists(select 1 from member_internal.own_bottle(a,from_bottle)) then raise exception using errcode='22023',message='BOTTLES_REQUEST_INVALID';end if;
 end if;
 for bottle in select b.id from public.personal_contexts c join public.tenants t on t.id=c.id and t.archived_at is null
   join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null
   join public.stock_lots s on s.owner_tenant_id=c.id join public.physical_bottles b on b.lot_id=s.id
  where c.owner_actor_id=a and (from_bottle is null or b.id>=from_bottle) order by b.id loop
  part:=public.read_personal_bottle_history(bottle,case when bottle=from_bottle then from_entry end);
  lines:=lines||array(select jsonb_build_object('bottleId',bottle,'wine',part#>'{bottle,wine}','capacityMl',part#>'{bottle,capacityMl}','gone',part#>'{bottle,gone}','entry',x.entry) from jsonb_array_elements(part->'rows') with ordinality x(entry,n) order by x.n);
  more:=part->>'next' is not null or cardinality(lines)>most;exit when more;
 end loop;
 return jsonb_build_object('rows',to_jsonb(lines[1:most]),'next',case when more then (lines[most]->>'bottleId')||'/'||(lines[most]#>>'{entry,entryId}') end);
end $$;

revoke all on function public.read_feed_records(text),public.read_wine_review_records(text),public.read_my_bottle_records(text) from public,anon,authenticated,service_role;
grant execute on function public.read_feed_records(text),public.read_wine_review_records(text),public.read_my_bottle_records(text) to authenticated;
notify pgrst,'reload schema';
