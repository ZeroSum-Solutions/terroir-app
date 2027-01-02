-- 0248: following a producer's page, and a page's posts for those who follow it. The contract is src/domains/pilot/feed/port.ts, with the rules that Feed and Producers agreed on.
-- Additive: one table and one more act in producer_history. Requires 0247. Replaces post_opens of 0238, feed_query_ok, feed_rows and feed_view of 0242, create_post,
-- change_audience and post_view of 0232, story_entries of 0244, read_feed_records of 0240 and producers_view of 0220.
--
-- WHO KNOWS. The person alone: no list, no number, no notice and no line in the history. A number that goes up by one would tell a team who it was. They tell it themselves with a
-- comment below a post for followers. A follow ends with `unfollow` or with the profile, and by nothing else: not when the page is hidden, nor with another team.
-- WHO READS a page's post for `followers`: whoever follows the page, and whoever is on the team that runs it now and isn't suspended (reads_page). Its writer reads their own as
-- before. Nothing goes by the person who wrote it, so a list never asks whether the reader follows that person: it would take longer for those who do.
-- FOLLOWING lists the posts of people and pages that one follows, and those with a wine that one watches, each once and without one's own. To be on a team is no follow.
-- NARROWING. The writer of a page's post can show it to fewer people, also while suspended or while the page is hidden: it only takes something back.
--
-- LOCKS. To follow: the account, one's own profile, the allowance. It waits for no page, team or other person, so no wait tells anything, and a page that is hidden at that moment
-- stays shut, because every read asks. To narrow: the account, the post, the page.
-- REFUSALS: those of 0213 and 0232. A page that this person can't open is FEED_NOT_FOUND, and `unfollow` answers the same for any id.
do $$begin
 if to_regclass('public.club_rooms') is null then
  raise exception using errcode='55000',message='PRODUCER_FOLLOWS_REQUIRES_0247';end if;
end $$;
-- Only the first lock waits. If another table is busy, the file stops with 55P03 before it changes anything: run it again.
do $$begin
 lock table public.producer_history in access exclusive mode;
 lock table public.member_profiles,public.producer_pages in share row exclusive mode nowait;
end $$;

create table public.producer_follows (
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 page_id uuid not null references public.producer_pages(page_id) on delete restrict,
 since timestamptz not null default clock_timestamp(),
 primary key(member_id,page_id)
);
create index producer_follows_list_idx on public.producer_follows(member_id,since desc,page_id desc);
create index producer_follows_page_idx on public.producer_follows(page_id);
alter table public.producer_follows enable row level security;
revoke all on public.producer_follows from public,anon,authenticated,service_role;
-- item_id: the post or the lesson.
alter table public.producer_history drop constraint producer_history_act_check,
 add constraint producer_history_act_check check(act in ('team_started','page_saved','invited','invite_withdrawn','joined','role_changed','removed','left','post_written','post_changed','post_deleted','lesson_written','lesson_changed','lesson_deleted')
  and (item_id is not null)=(act in ('post_written','post_changed','post_deleted','lesson_written','lesson_changed','lesson_deleted')));

create function member_internal.end_page_follows() returns trigger language plpgsql volatile security definer set search_path='' as $$
begin
 delete from public.producer_follows f where f.member_id=new.member_id;
 return null;
end $$;
create trigger member_profiles_end_page_follows_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_page_follows();
-- Who reads what is for a page's followers, and for a list all those pages of one person.
create function member_internal.reads_page(p_actor uuid,p_page uuid) returns boolean language plpgsql stable security definer set search_path='' as $$ begin return (
 select exists(select 1 from public.member_profiles m where m.actor_id=p_actor and m.closed_at is null and (exists(select 1 from public.producer_follows f where f.member_id=m.member_id and f.page_id=p_page)
  or (member_internal.page_role(m.member_id,p_page) is not null and not member_internal.is_suspended(p_actor))))
);end $$;
create function member_internal.pages_read(p_actor uuid) returns uuid[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(x.page_id),'{}') from public.member_profiles m cross join lateral (select f.page_id from public.producer_follows f where f.member_id=m.member_id
   union select c.page_id from public.producer_places s join public.producer_claims c on c.claim_id=s.team_id where s.member_id=m.member_id and s.until is null and member_internal.reads_page(p_actor,c.page_id)) x
 where m.actor_id=p_actor and m.closed_at is null $$;

create function member_internal.change_page_follow(p_operation_key uuid,p_kind text,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare act constant text:=split_part(p_kind,'_',1);mine public.member_profiles%rowtype;prior jsonb;page uuid;
begin
 if p_operation_key is null or p_kind not in ('follow_page','unfollow_page') or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','target'] or p_command-array['kind','target']<>'{}' or p_command->'kind'<>to_jsonb(act)
 or jsonb_typeof(p_command->'target')<>'object' or (p_command->'target')-array['kind','id']<>'{}' or p_command#>'{target,kind}' is distinct from '"producer_page"' or not member_internal.uuid_ok(p_command#>'{target,id}') then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 page:=(p_command#>>'{target,id}')::uuid;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,p_kind,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 if act='follow' then
  -- Held until the end, so no follow lands on a profile that closes at this moment.
  perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
  if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
  perform member_internal.assert_can_act(mine.actor_id,'follow',null);
  if not member_internal.can_see(mine.actor_id,'producer_page',page) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
  insert into public.producer_follows(member_id,page_id) values(mine.member_id,page) on conflict (member_id,page_id) do nothing;
 else
  delete from public.producer_follows f where f.member_id=mine.member_id and f.page_id=page;
 end if;
 return member_internal.remember(mine.actor_id,p_kind,p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',act,'target',p_command->'target'));
end $$;
create function public.follow_page(p_operation_key uuid,p_command jsonb) returns jsonb language sql volatile security definer set search_path='' as $$ select member_internal.change_page_follow(p_operation_key,'follow_page',p_command) $$;
create function public.unfollow_page(p_operation_key uuid,p_command jsonb) returns jsonb language sql volatile security definer set search_path='' as $$ select member_internal.change_page_follow(p_operation_key,'unfollow_page',p_command) $$;
-- One's own rows alone, and no answer about age: whether one page is followed, whatever it is, or all that can be opened now.
create function public.read_followed_pages(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;mark record;answer jsonb;
begin
 if jsonb_typeof(p_query) is distinct from 'object' or not coalesce(case p_query->>'view' when 'follow' then p_query-array['view','kind','id']='{}' and p_query->'kind'='"producer_page"' and member_internal.uuid_ok(p_query->'id')
   when 'follows' then p_query-array['view','after']='{}' and coalesce(jsonb_typeof(p_query->'after')='string',true) end,false) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 if p_query->>'view'='follow' then
  return member_internal.safety_answer('follow',jsonb_build_object('target',p_query-'view','iFollow',exists(select 1 from public.producer_follows f where f.member_id=mine.member_id and f.page_id=(p_query->>'id')::uuid)));end if;
 mark:=member_internal.page_after('FEED',p_query->>'after');
 select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.since,x.page_id),'r',jsonb_build_object('kind','producer_page','pageId',x.page_id,'name',x.name,'since',member_internal.moment(x.since)))
   order by x.since desc,x.page_id desc)) into answer
  from (select f.page_id,f.since,g.name from public.producer_follows f join public.producer_pages g on g.page_id=f.page_id
   where f.member_id=mine.member_id and (f.since,f.page_id)<(mark.at,mark.id) and member_internal.can_see(mine.actor_id,'producer_page',f.page_id) order by f.since desc,f.page_id desc limit 51) x;
 return member_internal.safety_answer('follows',answer);
end $$;

-- The rest is as it was, and knows followers of a page as well.
create or replace function member_internal.post_opens(p_viewer uuid,p_post uuid,p_report boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$ begin return (
 select coalesce((select not member_internal.is_hidden('post',p.post_id) and case when p.page_id is not null then member_internal.page_shows(p_viewer,p.page_id,p.team_id) and (p.audience='everyone'
   or (v.joined and ((v.age_confirmed and (p.audience='members' or (p.audience='followers' and (p_report or member_internal.reads_page(p_viewer,p.page_id))))) or (a.actor_id=p_viewer and member_internal.post_part(a.member_id,p)='writer'))))
  else (coalesce(a.actor_id=p_viewer and s.joined,false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
   and (p.audience='everyone' or (v.joined and v.age_confirmed and (p.audience='members'
    or (p.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes'))))))) end
  from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where p.post_id=p_post),false)
);end $$;
create or replace function member_internal.feed_query_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' then p->'view' in ('"latest"','"following"','"person"','"producer"','"wine"') and p-array['view','after','fromYear','toYear','id','editionId']='{}' and (p->'view'<>'"following"' or p-array['view','after']='{}')
  and coalesce(jsonb_typeof(p->'after')='string',true) and (p->'view'<>'"wine"' or not p ?| array['fromYear','toYear'] and (p->'id')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$'
   and coalesce((p->'editionId')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',true)) and (p->'view' not in ('"producer"','"person"') or p-array['view','id','after']='{}' and member_internal.uuid_ok(p->'id')) end,false) $$;
create or replace function member_internal.feed_rows(mine public.member_profiles,p_query jsonb,p_at timestamptz,p_id uuid,p_most integer) returns setof public.posts
language plpgsql stable security definer set search_path='' as $$
declare wines uuid[];editions uuid[];newest refcursor;own refcursor;followed refcursor;paged refcursor;pages uuid[]:=member_internal.pages_read(mine.actor_id);
begin
 if p_query->>'view'='wine' then
  select member_internal.wine_ids(n.wine_id),case when n.edition_id is not null then member_internal.wine_edition_ids(n.edition_id) end into wines,editions
   from member_internal.wine_now((p_query->>'id')::uuid,(p_query->>'editionId')::uuid) n;
  open newest for select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   where p.post_id in (select i.post_id from public.post_items i where i.wine_id=any(wines) and (editions is null or i.edition_id=any(editions)))
    and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id)
    and (p.audience='everyone' or (p.audience='members' and mine.member_id is not null) or p.author_member_id=mine.member_id
     or (p.audience='followers' and case when p.page_id is null then exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p.author_member_id and f.state='yes') else p.page_id=any(pages) end))
    and (p.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id))
   order by p.posted_at desc,p.post_id desc;
 elsif p_query->>'view'='producer' then
  open newest for select p.* from public.posts p where p.page_id=(p_query->>'id')::uuid and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id) and (p.audience='everyone' or (mine.member_id is not null and (p.audience='members' or p.page_id=any(pages) or p.author_member_id=mine.member_id)))
   order by p.posted_at desc,p.post_id desc;
 elsif p_query->>'view'='person' then
  open newest for select p.* from public.posts p where p.author_member_id=(p_query->>'id')::uuid and p.page_id is null and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id)
    and (p.audience='everyone' or (p.audience='members' and mine.member_id is not null) or p.author_member_id=mine.member_id
     or (p.audience='followers' and exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p.author_member_id and f.state='yes')))
   order by p.posted_at desc,p.post_id desc;
 elsif p_query->>'view'='following' then
  -- Three places again: whom they follow, the pages they follow, and the wines they watch. A post that stands in two of them comes once. Nothing of their own.
  open followed for select p.* from public.member_follows f join public.member_profiles a on a.member_id=f.followed_id join public.posts p on p.author_member_id=f.followed_id
   where f.follower_id=mine.member_id and f.state='yes' and p.page_id is null and p.deleted_at is null and p.audience<>'only_me' and (p.posted_at,p.post_id)<(p_at,p_id)
    and not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id)
   order by p.posted_at desc,p.post_id desc;
  open paged for select p.* from public.producer_follows f join public.posts p on p.page_id=f.page_id where f.member_id=mine.member_id and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id)
    and (p.author_member_id<>mine.member_id or member_internal.post_part(mine.member_id,p) is distinct from 'writer')
   order by p.posted_at desc,p.post_id desc;
  wines:=array(select i.id from public.wine_watches w cross join lateral member_internal.wine_now(w.wine_id,null) n cross join lateral unnest(member_internal.wine_ids(n.wine_id)) i(id) where w.member_id=mine.member_id);
  open newest for select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   where p.post_id in (select i.post_id from public.post_items i where i.wine_id=any(wines)) and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id)
    and (p.author_member_id<>mine.member_id or (p.page_id is not null and member_internal.post_part(mine.member_id,p) is distinct from 'writer'))
    and (p.audience in ('everyone','members') or (p.audience='followers' and case when p.page_id is null then exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p.author_member_id and f.state='yes') else p.page_id=any(pages) end))
    and (p.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id))
   order by p.posted_at desc,p.post_id desc;
  return query select distinct on (c.posted_at,c.post_id) c.* from (select * from member_internal.first_shown(mine.actor_id,followed,p_most) union all select * from member_internal.first_shown(mine.actor_id,paged,p_most)
    union all select * from member_internal.first_shown(mine.actor_id,newest,p_most)) c order by c.posted_at desc,c.post_id desc limit p_most;
  return;
 elsif mine.member_id is null then
  open newest for select p.* from public.posts p where p.deleted_at is null and p.audience='everyone' and (p.posted_at,p.post_id)<(p_at,p_id) order by p.posted_at desc,p.post_id desc;
 else
  -- 0213's three places and that of pages, so that it never walks through what is for the followers of people and pages that the reader doesn't follow.
  open newest for select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id where p.deleted_at is null and p.audience in ('everyone','members')
    and (p.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id)) and (p.posted_at,p.post_id)<(p_at,p_id)
   order by p.posted_at desc,p.post_id desc;
  open own for select p.* from public.posts p where p.deleted_at is null and p.audience in ('followers','only_me') and p.author_member_id=mine.member_id
    and (p.page_id is null or (p.page_id<>all(pages) and member_internal.post_part(mine.member_id,p)='writer')) and (p.posted_at,p.post_id)<(p_at,p_id)
   order by p.posted_at desc,p.post_id desc;
  open followed for select p.* from public.member_follows f join public.member_profiles a on a.member_id=f.followed_id join public.posts p on p.author_member_id=f.followed_id
   where f.follower_id=mine.member_id and f.state='yes' and p.page_id is null and p.deleted_at is null and p.audience='followers' and (p.posted_at,p.post_id)<(p_at,p_id)
    and not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id)
   order by p.posted_at desc,p.post_id desc;
  open paged for select p.* from public.posts p where p.page_id=any(pages) and p.deleted_at is null and p.audience='followers' and (p.posted_at,p.post_id)<(p_at,p_id) order by p.posted_at desc,p.post_id desc;
  return query select * from (select * from member_internal.first_shown(mine.actor_id,newest,p_most) union all select * from member_internal.first_shown(mine.actor_id,own,p_most)
    union all select * from member_internal.first_shown(mine.actor_id,followed,p_most) union all select * from member_internal.first_shown(mine.actor_id,paged,p_most)) c order by c.posted_at desc,c.post_id desc limit p_most;
  return;
 end if;
 return query select * from member_internal.first_shown(mine.actor_id,newest,p_most);
end $$;
create or replace function member_internal.feed_view(mine public.member_profiles,p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mark record;most constant integer:=20;answer jsonb;
begin
 if p_query->>'view' not in ('latest','following','wine','producer','person') or (p_query->>'view'='following' and mine.member_id is null) or p_query ?| array['fromYear','toYear'] or (p_query->>'view'='latest' and p_query ?| array['id','editionId']) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if mine.member_id is not null and not (p_query->>'view'='person' and (p_query->>'id')::uuid=mine.member_id) and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 mark:=member_internal.page_after('FEED',p_query->>'after');
 with found as materialized (select * from member_internal.feed_rows(mine,p_query,mark.at,mark.id,most+1)),
  page as (select * from found f order by f.posted_at desc,f.post_id desc limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.post_view(mine.actor_id,g::public.posts) order by g.posted_at desc,g.post_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(g.posted_at,g.post_id) from page g order by g.posted_at,g.post_id limit 1) end) into answer;
 return member_internal.safety_answer(p_query->>'view',answer);
end $$;
create or replace function public.create_post(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;made uuid;page uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','asPage','audience','text','wines','photos']
 or p_command-array['kind','asPage','audience','text','wines','photos']<>'{}' or p_command->'kind'<>'"create_post"'
 or p_command->'audience' not in ('"everyone"','"members"','"followers"','"only_me"')
 or not (p_command->'asPage'='null' or ((p_command->'asPage')::text ~ uuid_shape and p_command->'audience'<>'"only_me"'))
 or not (p_command->'text'='null' or (jsonb_typeof(p_command->'text')='string' and member_internal.words_ok(p_command->>'text',5000)))
 or not member_internal.post_wines_ok(p_command->'wines')
 or jsonb_typeof(p_command->'photos') not in ('null','object') or (jsonb_typeof(p_command->'photos')='object' and ((p_command->'photos')-array['photos','shown']<>'{}'
  or p_command#>'{photos,shown}' is distinct from '[]' or jsonb_typeof(p_command#>'{photos,photos}') is distinct from 'array')) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'create_post',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 -- Held until the end, so no post lands on a profile that closes at this moment.
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 page:=(p_command->>'asPage')::uuid;
 if page is not null then
  begin perform member_internal.assert_page_act(mine.member_id,page,'announce');
  exception when insufficient_privilege then raise exception using errcode='42501',message=case sqlerrm when 'SAFETY_NOT_OPEN' then sqlerrm else 'FEED_NOT_FOUND' end;end;
 end if;
 perform member_internal.assert_can_act(mine.actor_id,'post','post');
 if page is not null and p_command->'photos'<>'null' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if p_command->'text'='null' and coalesce(p_command#>'{photos,photos}','[]')='[]' and p_command->'wines'='[]' then raise exception using errcode='PT422',message='FEED_POST_EMPTY';end if;
 insert into public.posts(author_member_id,page_id,team_id,audience,text) values(mine.member_id,page,member_internal.page_team(page),p_command->>'audience',p_command->>'text') returning post_id into made;
 if not member_internal.name_post_wines(made,p_command->'wines') then raise exception using errcode='PT409',message='FEED_WINE_NOT_FOUND';end if;
 if p_command->'photos'<>'null' then
  begin perform member_internal.attach_media(mine.actor_id,'post',made,p_command->'photos');
  exception when invalid_parameter_value then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end;
 end if;
 if page is not null then perform member_internal.note_page_act(member_internal.page_team(page),'post_written',mine.member_id,made);end if;
 return member_internal.remember(mine.actor_id,'create_post',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','create_post','postId',made,'postVersion',1));
end $$;
create or replace function public.change_audience(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare sizes constant text[]:=array['everyone','members','followers','only_me'];mine public.member_profiles%rowtype;prior jsonb;post uuid;now_is public.posts%rowtype;step integer;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','postId','expectedVersion','audience']
 or p_command-array['kind','postId','expectedVersion','audience']<>'{}' or p_command->'kind'<>'"change_audience"'
 or (p_command->'postId')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$' or p_command->'audience' not in ('"everyone"','"members"','"followers"','"only_me"')
 or (case when (p_command->'expectedVersion')::text ~ '^[1-9][0-9]{0,15}$' then (p_command->>'expectedVersion')::bigint>9007199254740991 else true end) then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'change_audience',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 post:=(p_command->>'postId')::uuid;
 select * into now_is from public.posts p where p.post_id=post;
 if member_internal.post_part(mine.member_id,now_is) is distinct from 'writer' or now_is.deleted_at is not null then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 if now_is.page_id is not null and p_command->'audience'='"only_me"' then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 perform member_internal.lock_item('post',post);
 if now_is.page_id is not null then perform member_internal.lock_item('producer_page',now_is.page_id);end if;
 select * into now_is from public.posts p where p.post_id=post and p.deleted_at is null;
 if not found or member_internal.post_part(mine.member_id,now_is) is distinct from 'writer' then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 if now_is.version<>(p_command->>'expectedVersion')::bigint then raise exception using errcode='PT409',message='FEED_POST_CHANGED';end if;
 step:=array_position(sizes,p_command->>'audience')-array_position(sizes,now_is.audience);
 if step<0 then raise exception using errcode='PT409',message='FEED_AUDIENCE_FIXED';end if;
 if step>0 then update public.posts p set audience=p_command->>'audience',version=p.version+1 where p.post_id=post returning * into now_is;
  if now_is.page_id is not null then perform member_internal.note_page_act(now_is.team_id,'post_changed',mine.member_id,post);end if;end if;
 return member_internal.remember(mine.actor_id,'change_audience',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','change_audience','postId',post,'postVersion',now_is.version));
end $$;
create or replace function member_internal.post_view(p_reader uuid,p public.posts) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('postId',p.post_id,'author',case when p.page_id is null then member_internal.person(p.author_member_id)
   else (select jsonb_build_object('state','page','pageId',g.page_id,'name',g.name) from public.producer_pages g where g.page_id=p.page_id) end,'canChange',x.own,'canDelete',x.deletes,
  'postVersion',case when x.own then p.version end,'audience',p.audience,'text',p.text,'photos',member_internal.item_photos(p_reader,'post',p.post_id),
  'wines',(select coalesce(jsonb_agg(z.w order by z.n),'[]') from (select y.w,min(y.n) n from (select member_internal.name_wine(i.wine_id,i.edition_id) w,i.position n from public.post_items i where i.post_id=p.post_id) y
   where y.w is not null group by y.w) z),
  'postedAt',member_internal.moment(p.posted_at),'changedAt',member_internal.moment(p.changed_at),'likes','{"count":0,"mine":false}'::jsonb,'comments',(select count(*) from member_internal.comments_for(p_reader,p.post_id)))
 from (select coalesce(y.part='writer',false) own,coalesce(y.part='writer' or (y.part='manager' and not member_internal.is_suspended(p_reader)),false) deletes
  from (select member_internal.post_part((select m.member_id from public.member_profiles m where m.actor_id=p_reader and m.closed_at is null),p) part) y) x $$;
create or replace function member_internal.story_entries(p_actor uuid,p_wines uuid[],p_since timestamptz[],p_edition_id uuid,p_for text,p_mark text[],p_most integer)
returns table(wine_id uuid,said timestamptz,arrived timestamptz,kind text,id uuid,own text)
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;pages uuid[]:=member_internal.pages_read(p_actor);page record;ids uuid[];editions uuid[];since timestamptz;r record;who text;sees boolean;told boolean;n integer;b integer;
 -- What was answered, in 256 parts: one list gets slow with thousands of writers.
 known text[]:=array_fill(''::text,array[256]);
begin
 select m.* into mine from public.member_profiles m where m.actor_id=p_actor and m.closed_at is null;
 for i in 1..cardinality(p_wines) loop
  select w.* into page from member_internal.wine_now(p_wines[i],p_edition_id) w;
  continue when not found;
  wine_id:=p_wines[i];since:=p_since[i];told:=false;n:=0;ids:=member_internal.wine_ids(page.wine_id);
  editions:=case when page.edition_id is not null then member_internal.wine_edition_ids(page.edition_id) end;
  for r in select c.* from (
    select min(p.added_at) said,min(p.added_at) arrived,'wine_statement' kind,page.wine_id id,null::uuid writer,null::uuid page_id,null::uuid team_id,'everyone' audience,null::text own
     from public.wine_pages p where p.wine_id=any(ids) and editions is null having count(*)>0
    union all
    select t.at,t.at,'wine_statement',e.edition_id,null,null,null,'everyone',null
     from public.wine_page_editions e join (select x.year,min(x.added_at) at from public.wine_page_editions x where x.wine_id=any(ids) group by x.year) t on t.year is not distinct from e.year
     where e.wine_id=page.wine_id and not e.from_entry and (editions is null or e.edition_id=page.edition_id)
    union all
    select v.written_at,v.written_at,'wine_review',v.review_id,v.member_id,null,null,v.audience,case when v.member_id=mine.member_id then v.audience end
     from public.wine_reviews v where v.wine_id=any(ids) and v.deleted_at is null and v.written_at>since and (editions is null or v.edition_id=any(editions))
    union all
    select p.posted_at,i.arrived,'post',p.post_id,p.author_member_id,p.page_id,p.team_id,p.audience,case when p.author_member_id=mine.member_id and member_internal.post_part(mine.member_id,p)='writer' then p.audience end
     from (select x.post_id,min(x.named_at) arrived from public.post_items x where x.wine_id=any(ids) and x.named_at>since group by x.post_id having editions is null or bool_or(x.edition_id=any(editions))) i
      join public.posts p on p.post_id=i.post_id
     where p.deleted_at is null and not exists(select 1 from public.post_items y where y.post_id=i.post_id and y.wine_id=any(ids) and y.named_at<=since)
    union all
    -- team_id: the club. The clubs are looked at only to pass over the many that this reader can't open.
    select t.starts_at,i.arrived,'club_event',t.event_id,null,null,t.club_id,t.audience,null
     from (select x.event_id,min(x.shown_at) arrived from public.event_wines x where x.wine_id=any(ids) and x.shown_at>since group by x.event_id having editions is null or bool_or(x.edition_id=any(editions))) i
      join public.club_events t on t.event_id=i.event_id join public.clubs k on k.club_id=t.club_id
     where t.cancelled_at is null and not exists(select 1 from public.event_wines y where y.event_id=i.event_id and y.wine_id=any(ids) and y.shown_at<=since)
      and ((t.audience='everyone' and k.access<>'private' and k.closed_at is null) or exists(select 1 from public.club_members m where m.club_id=k.club_id and m.actor_id=mine.actor_id))
    union all
    -- One lookup per id, because the index of 0218 can't answer for an array. It arrived when a version first named the wine.
    select l.published_at,f.arrived,'lesson',l.lesson_id,null,l.page_id,l.team_id,'everyone',null
     from (select x.lesson_id,min(x.published_at) arrived from unnest(ids) o(id) join public.lesson_versions x on x.content->'wines' @> jsonb_build_array(jsonb_build_object('wineId',o.id)) group by x.lesson_id) f
      join public.lessons l on l.lesson_id=f.lesson_id where l.removed_at is null) c
   left join public.member_profiles a on a.member_id=c.writer
   where c.arrived>since and (c.audience in ('everyone','club') or (c.audience='members' and mine.member_id is not null) or c.writer=mine.member_id
     or (c.audience='followers' and case when c.page_id is null then exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=c.writer and f.state='yes') else c.page_id=any(pages) end))
    and (c.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id))
    and (p_for<>'new' or c.own is null)
    and (p_mark is null or (member_internal.moment(c.said) collate "C",member_internal.moment(c.arrived) collate "C",c.kind collate "C",c.id::text collate "C")<(p_mark[1],p_mark[2],p_mark[3],p_mark[4]))
   order by case when p_for='watch' then c.arrived else c.said end desc,c.arrived desc,c.kind collate "C" desc,c.id desc
  loop
   exit when n>=p_most;
   continue when p_for='watch' and r.own is not null and told;
   who:=concat_ws(' ',r.kind,r.audience,case when r.own is not null then 'own' end,coalesce(r.team_id,r.writer))||';';b:=1+(hashtextextended(who,0)&255)::integer;
   continue when strpos(known[b],'no '||who)>0;
   -- First, so that a no is never about this entry alone.
   continue when member_internal.is_hidden(r.kind,r.id);
   if strpos(known[b],'yes '||who)=0 then
    sees:=r.kind='wine_statement' or member_internal.can_see(p_actor,r.kind,r.id);
    known[b]:=known[b]||case when sees then 'yes ' else 'no ' end||who;
    continue when not sees;
   end if;
   -- Once pages were merged, somebody can have two reviews of one vintage, and only one of them stands. A lesson is here only while its newest version names the wine.
   continue when r.kind='wine_review' and cardinality(ids)>1 and exists(select 1 from public.wine_reviews o where o.member_id=r.writer and o.wine_id=any(ids) and o.review_id<>r.id and o.deleted_at is null)
     and not exists(select 1 from member_internal.reviews_now(page.wine_id,r.writer) w where (w.r).review_id=r.id);
   continue when r.kind='lesson' and not exists(select 1 from member_internal.lesson_newest(r.id) v cross join jsonb_array_elements(v.content->'wines') y(j)
     where (y.j->>'wineId')::uuid=any(ids) and (editions is null or (y.j->>'editionId')::uuid=any(editions)));
   said:=r.said;arrived:=r.arrived;kind:=r.kind;id:=r.id;own:=r.own;told:=true;
   n:=n+case when p_for='watch' and own is not null then 0 else 1 end;
   return next;
  end loop;
 end loop;
end $$;
create or replace function public.read_feed_records(p_after text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();me uuid:=mine.member_id;every uuid[];most constant integer:=50;mark record;answer jsonb;
begin
 mark:=member_internal.page_after('FEED',p_after);
 every:=array(select p.member_id from public.member_profiles p where p.actor_id=mine.actor_id);
 with found as materialized (
  select x.*,row_number() over(order by x.at desc,x.id desc) n from (
   (select 'post' kind,p.post_id id,p.posted_at at,null target from public.posts p where p.author_member_id=any(every) and p.deleted_at is null and (p.posted_at,p.post_id)<(mark.at,mark.id)
    order by p.posted_at desc,p.post_id desc limit most+1)
   union all
   (select 'comment',c.comment_id,c.written_at,null from public.comments c where c.author_member_id=me and c.deleted_at is null and (c.written_at,c.comment_id)<(mark.at,mark.id)
    order by c.written_at desc,c.comment_id desc limit most+1)
   union all
   (select 'follow',w.wine_id,w.since,'wine_page' from public.wine_watches w where w.member_id=me and (w.since,w.wine_id)<(mark.at,mark.id) order by w.since desc,w.wine_id desc limit most+1)
   union all
   (select 'follow',f.page_id,f.since,'producer_page' from public.producer_follows f where f.member_id=me and (f.since,f.page_id)<(mark.at,mark.id) order by f.since desc,f.page_id desc limit most+1)) x
  order by x.at desc,x.id desc limit most+1)
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('kind',f.kind,'at',member_internal.moment(f.at))||case f.kind
   when 'post' then (select jsonb_build_object('postId',p.post_id,'asPage',p.page_id,'audience',p.audience,'text',p.text,'changedAt',member_internal.moment(p.changed_at),'hidden',member_internal.is_hidden('post',p.post_id),
     'photos',(select coalesce(jsonb_agg(jsonb_build_object('mediaId',u.media_id,'description',u.description) order by u.position,u.media_id),'[]') from public.member_media_uses u where u.kind='post' and u.item_id=p.post_id),
     'wines',(select coalesce(jsonb_agg(jsonb_build_object('wineId',i.wine_id,'editionId',i.edition_id) order by i.position),'[]') from public.post_items i where i.post_id=p.post_id)) from public.posts p where p.post_id=f.id)
   when 'comment' then (select jsonb_build_object('commentId',c.comment_id,'postId',c.post_id,'replyTo',c.reply_to,'text',c.text,'hidden',member_internal.is_hidden('comment',c.comment_id)) from public.comments c where c.comment_id=f.id)
   else jsonb_build_object('target',jsonb_build_object('kind',f.target,'id',f.id)) end order by f.n) filter(where f.n<=most),'[]'),
  'next',case when count(*)>most then max(member_internal.page_mark(f.at,f.id)) filter(where f.n=most) end) into answer from found f;
 return member_internal.safety_answer('records',answer);
end $$;
create or replace function member_internal.producers_view(mine public.member_profiles,p jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare item uuid:=(p->>'id')::uuid;after_id uuid:=left(p->>'after',36)::uuid;after_name text:=substr(p->>'after',38);wanted text[];key text;g public.producer_pages%rowtype;answer jsonb;
begin
 if p->>'view'='directory' then
  if p ? 'name' then wanted:=string_to_array(member_internal.producer_key(p->>'name'),' ');end if;
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',x.page_id||' '||left(x.name_key,60),'r',member_internal.page_card(x)) order by left(x.name_key,60) collate "C",x.page_id)) into answer
   from (select * from public.producer_pages d where (after_id is null or (left(d.name_key,60) collate "C",d.page_id)>(after_name collate "C",after_id)) and not member_internal.is_hidden('producer_page',d.page_id)
    and (wanted is null or (cardinality(wanted)>0 and not exists(select 1 from unnest(wanted) w where position(' '||w in d.search_words)=0))) order by left(d.name_key,60) collate "C",d.page_id limit 51) x;
 elsif p->>'view'='of_wine' then
  select member_internal.producer_key(w.producer) into key from member_internal.wine_now(item,null) n join public.wine_pages w on w.wine_id=n.wine_id;
  select jsonb_build_object('pages',coalesce(jsonb_agg(x.card order by x.claimed desc,x.page_id),'[]')) into answer
   from (select d.page_id,t.claimed,member_internal.page_card(d) card from public.producer_pages d cross join lateral (select member_internal.page_team(d.page_id) is not null claimed) t
    where d.name_key=key and not member_internal.is_hidden('producer_page',d.page_id) order by t.claimed desc,d.page_id limit 5) x;
 else
  select * into g from public.producer_pages d where d.page_id=item;
  if not found or not member_internal.can_see(case when p->>'view'='page' then mine.actor_id end,'producer_page',item) then raise exception using errcode='42501',message='PRODUCER_NOT_FOUND';end if;
  if p->>'view'='page' then
   answer:=jsonb_build_object('page',member_internal.page_card(g)||jsonb_build_object('about',g.about,'photos','[]'::jsonb,'pageVersion',g.version),
    'me',case when mine.member_id is not null then jsonb_build_object('role',member_internal.page_role(mine.member_id,item),'placeId',member_internal.page_place(mine.member_id,item),'hiddenFor',member_internal.page_hidden_for(item),
     'invitedAs',(select i.role from public.producer_invites i where i.page_id=item and i.member_id=mine.member_id),
     'inviteId',(select i.invite_id from public.producer_invites i where i.page_id=item and i.member_id=mine.member_id),
     'claimId',(select c.claim_id from public.producer_claims c where c.page_id=item and c.member_id=mine.member_id and c.state='waiting'),
     'iFollow',case when exists(select 1 from public.producer_follows f where f.member_id=mine.member_id and f.page_id=item) then 'yes' else 'no' end) end);
  else
   select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',x.wine_id||' '||left(x.name,60),'r',jsonb_build_object('wineId',x.wine_id,'name',x.name)) order by left(x.name,60) collate "C",x.wine_id)) into answer
    from (select w.wine_id,w.name from public.wine_pages w where member_internal.producer_key(w.producer)=g.name_key and w.merged_into is null and member_internal.can_see(null,'wine_page',w.wine_id)
     and (after_id is null or (left(w.name,60) collate "C",w.wine_id)>(after_name collate "C",after_id)) order by left(w.name,60) collate "C",w.wine_id limit 51) x;
  end if;
 end if;
 return member_internal.safety_answer(p->>'view',answer);
end $$;

revoke all on function member_internal.end_page_follows(),member_internal.reads_page(uuid,uuid),member_internal.pages_read(uuid),member_internal.change_page_follow(uuid,text,jsonb),public.follow_page(uuid,jsonb),public.unfollow_page(uuid,jsonb),
 public.read_followed_pages(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.follow_page(uuid,jsonb),public.unfollow_page(uuid,jsonb),public.read_followed_pages(jsonb) to authenticated;
notify pgrst,'reload schema';
