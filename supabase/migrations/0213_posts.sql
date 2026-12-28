-- 0213: posts, the first step of the feed. The contract is src/domains/pilot/feed/port.ts, and "IN STEPS" there says what is not
-- here yet: a post with wines, a page's post, every other list, and changing a post are SAFETY_NOT_OPEN, never dropped in silence.
-- Additive: one table, one trigger on member_profiles, four functions. Requires 0212. Replaces four helpers of Safety, which learn
-- the kind `post`: item_facts, could_open and is_party (0208) and can_see (0210).
--
-- WHO SEES A POST. post_opens is `canSee` of safety/rules.ts for a post. can_see asks it again for every read, also of a photo: so a
-- block, a hide, a withdrawn consent or a deletion closes the photos of a post at the next request.
-- A DELETED POST loses its words and photos. The row stays with its author, audience and time, for the comments that come later.
-- A PROFILE THAT CLOSES, by any path, deletes its posts in the same transaction.
-- LOCKS: the account, one's own profile, the post, photos by id, the row of the post. A profile that closes takes no lock on a post.
--
-- Refusals (SQLSTATE, message): 22023 FEED_REQUEST_INVALID, 23505 FEED_KEY_CONFLICT, 42501 FEED_NOT_FOUND, PT422 FEED_POST_EMPTY,
-- and those of 0199 to 0206.
do $$begin
 if to_regprocedure('public.read_personal_bottle_history(uuid,text)') is null then
  raise exception using errcode='55000',message='POSTS_REQUIRES_0212';end if;
end $$;

create table public.posts (
 post_id uuid primary key default gen_random_uuid(),
 author_member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 audience text not null check(audience in ('everyone','members','followers','only_me')),
 text text check(text is null or member_internal.words_ok(text,5000)),
 version bigint not null default 1 check(version between 1 and 9007199254740991),
 posted_at timestamptz not null default clock_timestamp(),
 changed_at timestamptz,
 deleted_at timestamptz,
 check(deleted_at is null or text is null)
);
create index posts_latest_idx on public.posts(posted_at desc,post_id desc) where deleted_at is null;
create index posts_author_idx on public.posts(author_member_id);

insert into public.surface_switches(kind,is_on) values('post',false);
insert into public.write_allowances(action,hourly) values('post',30);

-- Whether a post is open to somebody, whatever became of it: a deleted one keeps its audience. Null as the viewer is a visitor. An
-- account that is turned off closes its posts while the profile is open. A report looks past what the author can cause: a block, a
-- withdrawn consent, a missing follow.
create function member_internal.post_opens(p_viewer uuid,p_post uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.is_hidden('post',p.post_id) and (coalesce(a.actor_id=p_viewer,false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
   and (p.audience='everyone' or (v.joined and v.age_confirmed and (p.audience='members'
    or (p.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes')))))))
  from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where p.post_id=p_post),false) $$;

-- 0208's with posts.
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
 from public.posts t join public.member_profiles a on a.member_id=t.author_member_id where p_kind='post' and t.post_id=p_item $$;

-- 0210's with posts.
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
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
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

-- 0208's with posts.
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true) else false end $$;

-- 0208's with posts.
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;

-- The photos of all of them are locked first, in one order.
create function member_internal.end_posts() returns trigger
language plpgsql security definer set search_path='' as $$
declare mine uuid[]:=array(select p.post_id from public.posts p where p.author_member_id=new.member_id and p.deleted_at is null order by p.post_id);
begin
 perform 1 from public.member_media m where m.media_id in (select u.media_id from public.member_media_uses u where u.kind='post' and u.item_id=any(mine)) order by m.media_id for update;
 perform member_internal.detach_media('post',x) from unnest(mine) x;
 update public.posts p set text=null,deleted_at=clock_timestamp() where p.post_id=any(mine) and p.deleted_at is null;
 return null;
end $$;
create trigger member_profiles_end_posts_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_posts();

create function public.create_post(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;made uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','asPage','audience','text','wines','photos']
 or p_command-array['kind','asPage','audience','text','wines','photos']<>'{}' or p_command->'kind'<>'"create_post"'
 or p_command->'audience' not in ('"everyone"','"members"','"followers"','"only_me"')
 or not (p_command->'asPage'='null' or ((p_command->'asPage')::text ~ uuid_shape and p_command->'audience'<>'"only_me"'))
 or not (p_command->'text'='null' or (jsonb_typeof(p_command->'text')='string' and member_internal.words_ok(p_command->>'text',5000)))
 or (case when jsonb_typeof(p_command->'wines')='array' then jsonb_array_length(p_command->'wines')>12 else true end)
 or jsonb_typeof(p_command->'photos') not in ('null','object') or coalesce(p_command#>'{photos,shown}','[]')<>'[]' then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'create_post',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 -- Held until the end, so no post lands on a profile that closes at this moment.
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 perform member_internal.assert_can_act(mine.actor_id,'post','post');
 if p_command->'asPage'<>'null' or p_command->'wines'<>'[]' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if p_command->'text'='null' and coalesce(p_command#>'{photos,photos}','[]')='[]' then raise exception using errcode='PT422',message='FEED_POST_EMPTY';end if;
 insert into public.posts(author_member_id,audience,text) values(mine.member_id,p_command->>'audience',p_command->>'text') returning post_id into made;
 if p_command->'photos'<>'null' then perform member_internal.attach_media(mine.actor_id,'post',made,p_command->'photos');end if;
 return member_internal.remember(mine.actor_id,'create_post',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','create_post','postId',made,'postVersion',1));
end $$;

-- Taking something back: no switch, age, consent, suspension or allowance refuses it, and a post that a moderator hid goes too. Whose it
-- is comes before the wait for it, so nobody else learns that it is there.
create function public.delete_post(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;post uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','postId'] or p_command-array['kind','postId']<>'{}'
 or p_command->'kind'<>'"delete_post"' or (p_command->'postId')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$' then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'delete_post',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 post:=(p_command->>'postId')::uuid;
 if not exists(select 1 from public.posts p where p.post_id=post and p.author_member_id=mine.member_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 perform member_internal.lock_item('post',post);
 perform member_internal.detach_media('post',post);
 update public.posts p set text=null,deleted_at=clock_timestamp() where p.post_id=post and p.deleted_at is null;
 if not found then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 return member_internal.remember(mine.actor_id,'delete_post',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','delete_post','postId',post));
end $$;

-- A post as one reader gets it, once can_see said yes. Its wines, likes and comments come with their own migrations.
create function member_internal.post_view(p_reader uuid,p public.posts) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('postId',p.post_id,'author',member_internal.person(p.author_member_id),'canChange',x.own,'canDelete',x.own,
  'postVersion',case when x.own then p.version end,'audience',p.audience,'text',p.text,'photos',member_internal.item_photos(p_reader,'post',p.post_id),'wines','[]'::jsonb,
  'postedAt',member_internal.moment(p.posted_at),'changedAt',member_internal.moment(p.changed_at),'likes','{"count":0,"mine":false}'::jsonb,'comments',0)
 from (select a.actor_id=p_reader own from public.member_profiles a where a.member_id=p.author_member_id) x $$;

-- The lists of posts, newest first, twenty a page. Only `latest` is there yet: every post that the reader may see, without those by
-- people they muted. A list never says that it left something out.
create function public.read_feed(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;mark record;most constant integer:=20;answer jsonb;
begin
 if jsonb_typeof(p_query) is distinct from 'object' or coalesce(p_query->'view' not in ('"latest"','"following"','"person"','"producer"','"wine"'),true)
 or p_query-array['view','after','fromYear','toYear','id','editionId']<>'{}' or coalesce(jsonb_typeof(p_query->'after')<>'string',false) then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 if p_query-'after'<>'{"view":"latest"}' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 mark:=member_internal.page_after('FEED',p_query->>'after');
 with found as materialized (select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   where p.deleted_at is null and (p.posted_at,p.post_id)<(mark.at,mark.id) and (p.audience<>'only_me' or p.author_member_id=mine.member_id)
    and not member_internal.has_muted(mine.actor_id,a.actor_id) and member_internal.can_see(mine.actor_id,'post',p.post_id)
   order by p.posted_at desc,p.post_id desc limit most+1),
  page as (select * from found f order by f.posted_at desc,f.post_id desc limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.post_view(mine.actor_id,g::public.posts) order by g.posted_at desc,g.post_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(g.posted_at,g.post_id) from page g order by g.posted_at,g.post_id limit 1) end) into answer;
 return member_internal.safety_answer('latest',answer);
end $$;

-- One's own post opens without a current age answer. For any other, the age comes first, so the refusal tells nothing about the post.
create function public.read_post(p_post_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;found public.posts%rowtype;
begin
 if p_post_id is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 select * into found from public.posts p where p.post_id=p_post_id;
 if found.author_member_id is distinct from mine.member_id and not (member_internal.standing(mine.member_id)).age_confirmed then
  raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not member_internal.can_see(mine.actor_id,'post',p_post_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 return member_internal.safety_answer('post',jsonb_build_object('state','shown','post',member_internal.post_view(mine.actor_id,found)));
end $$;

alter table public.posts enable row level security;
revoke all on public.posts from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.create_post(uuid,jsonb),public.delete_post(uuid,jsonb),public.read_feed(jsonb),public.read_post(uuid) from public,anon,authenticated,service_role;
grant execute on function public.create_post(uuid,jsonb),public.delete_post(uuid,jsonb),public.read_feed(jsonb),public.read_post(uuid) to authenticated;
notify pgrst,'reload schema';
