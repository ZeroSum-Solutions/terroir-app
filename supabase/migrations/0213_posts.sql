-- 0213: posts, the first step of the feed. The contract is src/domains/pilot/feed/port.ts, and "IN STEPS" there says what is not
-- here yet: a post with wines, a page's post, every other list, and changing a post are SAFETY_NOT_OPEN, never dropped in silence.
-- Additive: one table, one trigger on member_profiles, four functions. Requires 0212. Replaces four helpers of Safety, which learn
-- the kind `post`: item_facts, could_open and is_party (0208) and can_see (0210). And because a post can be private and can go, the
-- locks of report_content (0203), decide_case (0204) and assert_can_act (0206).
--
-- WHO SEES A POST. post_opens is `canSee` of safety/rules.ts for a post. can_see asks it again for every read, also of a photo: so a
-- block, a hide, a withdrawn consent or a deletion closes the photos of a post at the next request.
-- A DELETED POST loses its words and photos. The row stays with its author, audience and time, for the comments that come later.
-- A PROFILE THAT CLOSES, by any path, deletes its posts in the same transaction.
-- LOCKS: the account, one's own profile, the post, photos by id, the row of the post. A profile that closes takes no lock on a post:
-- whoever acts on one holds the writer's profile first.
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
create index posts_latest_idx on public.posts(posted_at desc,post_id desc) where deleted_at is null and audience in ('everyone','members');
create index posts_author_idx on public.posts(author_member_id,posted_at desc,post_id desc) where deleted_at is null;

insert into public.surface_switches(kind,is_on) values('post',false);
insert into public.write_allowances(action,hourly) values('post',30);

-- Whether a post is open to somebody, whatever became of it: a deleted one keeps its audience. Null as the viewer is a visitor. An
-- account that is turned off closes its posts while the profile is open. A report looks past what the author can cause: a block, a
-- withdrawn consent, a missing follow.
create function member_internal.post_opens(p_viewer uuid,p_post uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.is_hidden('post',p.post_id) and (coalesce(a.actor_id=p_viewer and (a.closed_at is not null or s.joined),false) or (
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

-- Why this person may not report the item, or null.
create function member_internal.report_refusal(p_actor uuid,p_kind text,p_item uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when f.there is null then 'SAFETY_NOT_FOUND' when not f.shared and f.author_actor_id=p_actor then 'SAFETY_SELF'
  when f.deleted or member_internal.is_hidden(p_kind,p_item) or not member_internal.could_open(p_actor,p_kind,p_item) then 'SAFETY_NOT_FOUND' end
 from (select 1) x left join lateral (select true there,i.* from member_internal.item_facts(p_kind,p_item) i) f on true $$;

-- What a report and a decision hold: the writer's open profile and the pair, so neither lands after a block or on the post of a
-- profile that closes at this moment, and then the item. What is shared has no writer to wait for.
create function member_internal.lock_case(p_actor uuid,p_kind text,p_item uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare writer uuid:=(member_internal.case_facts(p_kind,p_item)).author_member_id;
begin
 if writer is not null then perform member_internal.lock_pair(p_actor,writer);end if;
 perform member_internal.lock_item(p_kind,p_item);
end $$;

-- 0203's. Whoever may not report the item waits for nobody, or the wait would tell that it is there. It asks again under the locks.
create or replace function public.report_content(p_operation_key uuid,p_kind text,p_item uuid,p_reason text,p_note text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;f record;made public.content_reports%rowtype;same boolean;waiting integer;version_digest text;refusal text;outcome text:='unchanged';
begin
 if p_operation_key is null or p_item is null or coalesce(p_kind !~ '^[a-z][a-z_]{2,40}$',true) or (p_note is not null and not member_internal.words_ok(p_note,1000))
 or coalesce(p_reason not in ('spam','harassment','hate','threat','sexual','minor','private_details','impersonation','false_wine','other'),true)
 or (p_reason='other' and p_note is null) then raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 req:=jsonb_build_array(p_kind,p_item,p_reason,p_note);
 prior:=member_internal.replay('SAFETY',mine.actor_id,'report',p_operation_key,req);
 if prior is not null then return prior;end if;
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not exists(select 1 from public.surface_switches w where w.kind=p_kind) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 refusal:=member_internal.report_refusal(mine.actor_id,p_kind,p_item);
 if refusal is null then
  perform member_internal.lock_case(mine.actor_id,p_kind,p_item);
  refusal:=member_internal.report_refusal(mine.actor_id,p_kind,p_item);
 end if;
 if refusal is not null then raise exception using errcode=case refusal when 'SAFETY_SELF' then '22023' else '42501' end,message=refusal;end if;
 select * into f from member_internal.item_facts(p_kind,p_item);
 version_digest:=member_internal.request_digest(jsonb_build_array(f.words,f.photos));
 select count(*),coalesce(bool_or(r.digest=version_digest),false) into waiting,same from public.content_reports r
  where r.kind=p_kind and r.item_id=p_item and r.reporter_actor_id=mine.actor_id and r.number>member_internal.reports_closed(p_kind,p_item);
 if same or waiting>=3 then
  select * into made from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.reporter_actor_id=mine.actor_id order by r.number desc limit 1;
 else
  perform member_internal.use_allowance(mine.actor_id,'report');
  insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,note,item_text,photos,photo_ids,digest)
   values(p_kind,p_item,1+(select count(*) from public.content_reports r where r.kind=p_kind and r.item_id=p_item),mine.actor_id,f.author_actor_id,f.author_member_id,f.shared,
    p_reason,p_note,f.words,f.photos,array(select (x->>'mediaId')::uuid from jsonb_array_elements(f.photos) x),version_digest) returning * into made;
  outcome:='done';
 end if;
 return member_internal.remember(mine.actor_id,'report',p_operation_key,req,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','report',
  'item',jsonb_build_object('kind',p_kind,'id',p_item),'reportId',made.report_id,'outcome',outcome));
end $$;

-- 0204's, in the same way.
create or replace function public.decide_case(p_operation_key uuid,p_kind text,p_item uuid,p_action text,p_rule text,p_days integer,p_note text,
 p_seen_reports integer,p_seen_decisions integer,p_seen_suspensions integer) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;refusal text;person uuid;c record;decision uuid;at timestamptz;
begin
 if p_operation_key is null or p_item is null or coalesce(p_kind !~ '^[a-z][a-z_]{2,40}$',true) or not member_internal.words_ok(p_note,1000)
 or coalesce(p_action not in ('dismiss','hide','restore','warn','suspend','lift'),true) or (p_rule is not null)<>(p_action in ('hide','warn','suspend'))
 or coalesce(p_rule not in ('spam','harassment','hate','threat','sexual','minor','private_details','impersonation','false_wine','other'),false)
 or (p_days is not null and (p_action<>'suspend' or p_days not in (1,7,30)))
 or coalesce(p_seen_reports<1,true) or coalesce(p_seen_decisions<0,true) or coalesce(p_seen_suspensions<0,true) then
  raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 req:=jsonb_build_array(p_kind,p_item,p_action,p_rule,p_days,p_note,p_seen_reports,p_seen_decisions,p_seen_suspensions);
 prior:=member_internal.replay('SAFETY',mine.actor_id,'decide',p_operation_key,req);
 if prior is not null then return prior;end if;
 refusal:=member_internal.review_refusal(mine.actor_id,p_kind,p_item);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 perform member_internal.lock_case(mine.actor_id,p_kind,p_item);
 -- The moderator's own standing holds until the end, so none decides after they were suspended.
 for person in select x from unnest(array[mine.actor_id,case when p_action in ('suspend','lift') then (member_internal.case_facts(p_kind,p_item)).author_actor_id end]) x where x is not null order by x loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||person,202));end loop;
 refusal:=member_internal.review_refusal(mine.actor_id,p_kind,p_item);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 select * into c from member_internal.case_facts(p_kind,p_item);
 if p_seen_reports>c.reports or p_seen_decisions<>c.decisions or (p_action in ('suspend','lift') and p_seen_suspensions<>c.suspensions) then
  raise exception using errcode='PT409',message='SAFETY_CASE_CHANGED';end if;
 if not p_action=any(c.actions) then raise exception using errcode='PT409',message='SAFETY_ACTION_UNAVAILABLE';end if;
 at:=clock_timestamp();
 insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,item_made_at,created_at)
  values(p_kind,p_item,c.decisions+1,p_action,p_rule,at+make_interval(days=>p_days),p_note,p_seen_reports,mine.actor_id,mine.member_id,
   c.author_actor_id,c.made_at,at) returning decision_id into decision;
 return member_internal.remember(mine.actor_id,'decide',p_operation_key,req,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','decide',
  'item',jsonb_build_object('kind',p_kind,'id',p_item),'action',p_action,'decisionId',decision));
end $$;

-- 0206's. It holds its answer until the end: a suspension takes the same lock on the person, and a switch that goes off waits for the
-- row. So nothing lands after either, also when the command waits for a photo.
create or replace function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 -- Saving a profile changes this row after it asked here. A decision about the person holds the row first and then their lock, so the
 -- row comes first here too, or the two would wait for each other.
 if p_action='profile' then perform 1 from public.member_profiles p where p.actor_id=p_actor and p.closed_at is null for no key update;end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||p_actor,202));
 perform member_internal.assert_standing(p_actor);
 if p_kind is not null then
  perform 1 from public.surface_switches w where w.kind=p_kind and w.is_on for share;
  if not found then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 end if;
 perform member_internal.use_allowance(p_actor,p_action);
end $$;

-- First it locks all the person's photos in one order, as remove_member_media does after it when the account goes.
create function member_internal.end_posts() returns trigger
language plpgsql security definer set search_path='' as $$
declare mine uuid[]:=array(select p.post_id from public.posts p where p.author_member_id=new.member_id and p.deleted_at is null order by p.post_id);
begin
 perform 1 from public.member_media m where m.owner_actor_id=new.actor_id and m.deleted_at is null order by m.media_id for update;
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
 or jsonb_typeof(p_command->'photos') not in ('null','object') or (jsonb_typeof(p_command->'photos')='object' and ((p_command->'photos')-array['photos','shown']<>'{}'
  or p_command#>'{photos,shown}' is distinct from '[]' or jsonb_typeof(p_command#>'{photos,photos}') is distinct from 'array')) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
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
 if p_command->'photos'<>'null' then
  begin perform member_internal.attach_media(mine.actor_id,'post',made,p_command->'photos');
  exception when invalid_parameter_value then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end;
 end if;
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
-- people they muted. A list never says that it left something out. It looks in three places, so it never walks through what is for
-- the followers of people that the reader doesn't follow.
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
 with found as materialized (select * from (
   (select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id where p.deleted_at is null and p.audience in ('everyone','members')
     and not member_internal.has_muted(mine.actor_id,a.actor_id) and (p.posted_at,p.post_id)<(mark.at,mark.id) and member_internal.can_see(mine.actor_id,'post',p.post_id) order by p.posted_at desc,p.post_id desc limit most+1)
   union all
   (select p.* from public.posts p where p.deleted_at is null and p.audience in ('followers','only_me') and p.author_member_id=mine.member_id
     and (p.posted_at,p.post_id)<(mark.at,mark.id) and member_internal.can_see(mine.actor_id,'post',p.post_id) order by p.posted_at desc,p.post_id desc limit most+1)
   union all
   select q.* from public.member_follows f join public.member_profiles a on a.member_id=f.followed_id cross join lateral (
     select p.* from public.posts p where p.deleted_at is null and p.audience='followers' and p.author_member_id=f.followed_id
     and (p.posted_at,p.post_id)<(mark.at,mark.id) and member_internal.can_see(mine.actor_id,'post',p.post_id) order by p.posted_at desc,p.post_id desc limit most+1) q
    where f.follower_id=mine.member_id and f.state='yes' and not member_internal.has_muted(mine.actor_id,a.actor_id)) c
   order by c.posted_at desc,c.post_id desc limit most+1),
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
