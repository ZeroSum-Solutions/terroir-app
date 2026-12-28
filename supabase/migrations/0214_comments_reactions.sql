-- 0214: comments, the second step of the feed. The contract is src/domains/pilot/feed/port.ts. Not here yet, and named in "IN STEPS"
-- there: likes, notices and visitors. Additive: one table, one trigger on member_profiles, four functions.
-- Requires 0213. Replaces 0213's post_opens, item_facts, can_see, could_open, is_party, lock_case, post_view and read_post, and 0204's
-- review_refusal, which learn the kind `comment`.
--
-- WHO SEES A COMMENT. Whoever the post is open to, also when it was deleted, and to whom comment_opens opens the comment: both are
-- `canSeeComment` of feed/rules.ts. can_see asks them again at every read.
-- A DELETED COMMENT loses its words. The row stays with its writer, post and time, so that an answer still hangs from something.
-- A PROFILE THAT CLOSES, by any path, deletes its comments in the same transaction.
-- LOCKS: the account, one's own profile, everybody involved (lock_people), the post, the comment. Then the state is read again.
--
-- Refusals (SQLSTATE, message): 22023 FEED_REQUEST_INVALID, 23505 FEED_KEY_CONFLICT, 42501 FEED_NOT_FOUND, PT409 FEED_POST_CHANGED and
-- FEED_AUDIENCE_FIXED, and those of 0199 to 0206.
do $$begin
 if to_regprocedure('public.read_post(uuid)') is null then
  raise exception using errcode='55000',message='COMMENTS_REACTIONS_REQUIRES_0213';end if;
end $$;

create table public.comments (
 comment_id uuid primary key default gen_random_uuid(),
 post_id uuid not null references public.posts(post_id) on delete restrict,
 author_member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 reply_to uuid,
 text text check(text is null or member_internal.words_ok(text,1000)),
 written_at timestamptz not null default clock_timestamp(),
 deleted_at timestamptz,
 unique(post_id,comment_id),
 foreign key(post_id,reply_to) references public.comments(post_id,comment_id) on delete restrict,
 check(reply_to<>comment_id),
 check((deleted_at is null)=(text is not null))
);
create index comments_post_idx on public.comments(post_id,written_at,comment_id);
create index comments_author_idx on public.comments(author_member_id) where deleted_at is null;

insert into public.surface_switches(kind,is_on) values('comment',false);
insert into public.write_allowances(action,hourly) values('comment',120);

-- 0213's, but nothing stays somebody's own once the profile that wrote it has closed. A person who joins again under a new profile is
-- then a reader like any other of what others said below their old posts: nobody at all below one for followers, or for only me.
create or replace function member_internal.post_opens(p_viewer uuid,p_post uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.is_hidden('post',p.post_id) and (coalesce(a.actor_id=p_viewer and s.joined,false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
   and (p.audience='everyone' or (v.joined and v.age_confirmed and (p.audience='members'
    or (p.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes')))))))
  from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where p.post_id=p_post),false) $$;

-- What a writer's comments below one post mean for a viewer: a block between the writer and the post's author closes them to
-- everybody, and so does a writer's withdrawn agreement or an account that is off. The withdrawn agreement leaves them open to the writer.
create function member_internal.writer_opens(p_viewer uuid,p_writer uuid,p_post uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.blocked_between(a.actor_id,w.actor_id) and (coalesce(a.actor_id=p_viewer and s.joined,false)
   or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
  from public.member_profiles a cross join lateral member_internal.standing(a.member_id) s
   join public.posts t on t.post_id=p_post join public.member_profiles w on w.member_id=t.author_member_id
  where a.member_id=p_writer),false) $$;

-- The part of `canSeeComment` that is about the comment itself; post_opens is the other. A report looks past what a writer can cause.
create function member_internal.comment_opens(p_viewer uuid,c public.comments,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(c.deleted_at is null and not member_internal.is_hidden('comment',c.comment_id)
  and (p_report or member_internal.writer_opens(p_viewer,c.author_member_id,c.post_id)),false) $$;

-- What one reader finds below a post that is open to them: without those by people they muted. It asks once for the age and once about each writer,
-- so a long conversation costs what its writers cost. They are other people's words, so without a current age answer there are none:
-- an author who opens their own post then finds no number either.
create function member_internal.comments_for(p_reader uuid,p_post uuid) returns setof public.comments
language sql stable security definer set search_path='' as $$
 with allowed as (select (member_internal.actor_standing(p_reader)).age_confirmed yes),
  writers as materialized (select a.member_id from (select distinct c.author_member_id from public.comments c where (select yes from allowed) and c.post_id=p_post and c.deleted_at is null) o
   join public.member_profiles a on a.member_id=o.author_member_id
  where not member_internal.has_muted(p_reader,a.actor_id) and member_internal.writer_opens(p_reader,a.member_id,p_post))
 select c.* from public.comments c join writers w on w.member_id=c.author_member_id
 where (select yes from allowed) and c.post_id=p_post and c.deleted_at is null and not member_internal.is_hidden('comment',c.comment_id) $$;

-- 0213's with comments: the words alone.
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
 from public.comments c join public.member_profiles a on a.member_id=c.author_member_id where p_kind='comment' and c.comment_id=p_item $$;

-- 0213's with comments.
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
 if p_kind='comment' then return coalesce((select member_internal.post_opens(p_viewer,c.post_id,false) and member_internal.comment_opens(p_viewer,c,false) from public.comments c where c.comment_id=p_item),false);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

-- 0213's with comments.
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false) else false end $$;

-- 0213's with comments.
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;

-- Holds two or three people: their accounts and open profiles, and then each pair of them, in one order for everybody. So a block
-- between any two waits, also between two others than the caller, and so does an account that is being turned off.
create function member_internal.lock_people(p_members uuid[]) returns void
language plpgsql volatile security definer set search_path='' as $$
declare pair text;
begin
 perform 1 from public.actors a where a.id in (select p.actor_id from public.member_profiles p where p.member_id=any(p_members)) order by a.id for share;
 perform 1 from public.member_profiles p where p.member_id=any(p_members) and p.closed_at is null order by p.member_id for share;
 for pair in select distinct 'member_pair:'||x.actor_id||':'||y.actor_id from public.member_profiles x join public.member_profiles y on x.actor_id<y.actor_id
  where x.member_id=any(p_members) and y.member_id=any(p_members) order by 1 loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pair,200));end loop;
end $$;

-- 0213's. A comment is below a post, so the post's author counts too, and the post comes first.
create or replace function member_internal.lock_case(p_actor uuid,p_kind text,p_item uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare writer uuid:=(member_internal.case_facts(p_kind,p_item)).author_member_id;
begin
 if p_kind='comment' then
  perform member_internal.lock_people(array(select p.member_id from public.member_profiles p where p.actor_id=p_actor and p.closed_at is null)||writer||t.author_member_id)
   from public.comments c join public.posts t on t.post_id=c.post_id where c.comment_id=p_item;
  perform member_internal.lock_item('post',c.post_id) from public.comments c where c.comment_id=p_item;
 elsif writer is not null then perform member_internal.lock_pair(p_actor,writer);end if;
 perform member_internal.lock_item(p_kind,p_item);
end $$;

-- 0204's. A block with the author of the post closes what is below it too, so there a moderator needs somebody else's report as well.
create or replace function member_internal.review_refusal(p_actor uuid,p_kind text,p_item uuid) returns text
language sql stable security definer set search_path='' as $$
 select coalesce(member_internal.moderator_refusal(p_actor),case when not exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item
    and (r.shared or r.reporter_actor_id<>p_actor or not (coalesce(member_internal.blocked_between(p_actor,r.author_actor_id),false)
     or (p_kind='comment' and exists(select 1 from public.comments c join public.posts t on t.post_id=c.post_id join public.member_profiles a on a.member_id=t.author_member_id
      where c.comment_id=p_item and member_internal.blocked_between(p_actor,a.actor_id))))))
   or member_internal.is_party(p_actor,p_kind,p_item) then 'SAFETY_NOT_FOUND' end) $$;

-- 0213's, and it counts what the reader would find below.
create or replace function member_internal.post_view(p_reader uuid,p public.posts) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('postId',p.post_id,'author',member_internal.person(p.author_member_id),'canChange',x.own,'canDelete',x.own,
  'postVersion',case when x.own then p.version end,'audience',p.audience,'text',p.text,'photos',member_internal.item_photos(p_reader,'post',p.post_id),'wines','[]'::jsonb,
  'postedAt',member_internal.moment(p.posted_at),'changedAt',member_internal.moment(p.changed_at),'likes','{"count":0,"mine":false}'::jsonb,'comments',(select count(*) from member_internal.comments_for(p_reader,p.post_id)))
 from (select a.actor_id=p_reader own from public.member_profiles a where a.member_id=p.author_member_id) x $$;

-- 0213's, and a deleted post says so while this reader still finds a comment below it. That is about other people's words, so there the
-- age is asked of its author too.
create or replace function public.read_post(p_post_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;found public.posts%rowtype;
begin
 if p_post_id is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 select * into found from public.posts p where p.post_id=p_post_id;
 if (found.author_member_id is distinct from mine.member_id or found.deleted_at is not null) and not (member_internal.standing(mine.member_id)).age_confirmed then
  raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if found.deleted_at is not null and member_internal.post_opens(mine.actor_id,p_post_id,false) and exists(select 1 from member_internal.comments_for(mine.actor_id,p_post_id)) then
  return member_internal.safety_answer('post',jsonb_build_object('state','deleted','postId',p_post_id));end if;
 if not member_internal.can_see(mine.actor_id,'post',p_post_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 return member_internal.safety_answer('post',jsonb_build_object('state','shown','post',member_internal.post_view(mine.actor_id,found)));
end $$;

create function member_internal.end_comments() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update public.comments c set text=null,deleted_at=clock_timestamp() where c.author_member_id=new.member_id and c.deleted_at is null;
 return null;
end $$;
create trigger member_profiles_end_comments_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_comments();

-- Whoever can't see the post, or the comment they answer, waits for nobody, or the wait would tell that it is there. All is asked again
-- under the locks. The person's own standing comes first: it says nothing about the post.
create function public.add_comment(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;post uuid;answered uuid;made uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','postId','replyTo','text']
 or p_command-array['kind','postId','replyTo','text']<>'{}' or p_command->'kind'<>'"add_comment"' or (p_command->'postId')::text !~ uuid_shape
 or not (p_command->'replyTo'='null' or (p_command->'replyTo')::text ~ uuid_shape)
 or jsonb_typeof(p_command->'text')<>'string' or not member_internal.words_ok(p_command->>'text',1000) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'add_comment',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 post:=(p_command->>'postId')::uuid;answered:=(p_command->>'replyTo')::uuid;
 perform member_internal.assert_standing(mine.actor_id);
 if not member_internal.can_see(mine.actor_id,'post',post) or (answered is not null and not (member_internal.can_see(mine.actor_id,'comment',answered)
  and exists(select 1 from public.comments c where c.comment_id=answered and c.post_id=post))) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 perform member_internal.lock_people(array[mine.member_id]||array(select p.author_member_id from public.posts p where p.post_id=post union select c.author_member_id from public.comments c where c.comment_id=answered));
 perform member_internal.lock_item('post',post);
 if answered is not null then perform member_internal.lock_item('comment',answered);end if;
 perform member_internal.assert_can_act(mine.actor_id,'comment','comment');
 if not member_internal.can_see(mine.actor_id,'post',post) or (answered is not null and not member_internal.can_see(mine.actor_id,'comment',answered)) then
  raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 insert into public.comments(post_id,author_member_id,reply_to,text) values(post,mine.member_id,answered,p_command->>'text') returning comment_id into made;
 return member_internal.remember(mine.actor_id,'add_comment',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_comment','postId',post,'commentId',made));
end $$;

-- Taking something back, as in delete_post: also below a post that the person can't open any more, and a comment that a moderator hid.
create function public.delete_comment(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;gone uuid;post uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','commentId'] or p_command-array['kind','commentId']<>'{}'
 or p_command->'kind'<>'"delete_comment"' or (p_command->'commentId')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$' then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'delete_comment',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 gone:=(p_command->>'commentId')::uuid;
 select c.post_id into post from public.comments c where c.comment_id=gone and c.author_member_id=mine.member_id;
 if not found then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 perform member_internal.lock_item('post',post);
 perform member_internal.lock_item('comment',gone);
 update public.comments c set text=null,deleted_at=clock_timestamp() where c.comment_id=gone and c.deleted_at is null;
 if not found then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 return member_internal.remember(mine.actor_id,'delete_comment',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','delete_comment','commentId',gone));
end $$;

-- Only to fewer readers, which is taking something back: no switch, rate, age or suspension stops it, nor does a moderator's hide.
create function public.change_audience(p_operation_key uuid,p_command jsonb) returns jsonb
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
 if not exists(select 1 from public.posts p where p.post_id=post and p.author_member_id=mine.member_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 perform member_internal.lock_item('post',post);
 select * into now_is from public.posts p where p.post_id=post and p.deleted_at is null;
 if not found then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 if now_is.version<>(p_command->>'expectedVersion')::bigint then raise exception using errcode='PT409',message='FEED_POST_CHANGED';end if;
 step:=array_position(sizes,p_command->>'audience')-array_position(sizes,now_is.audience);
 if step<0 then raise exception using errcode='PT409',message='FEED_AUDIENCE_FIXED';end if;
 if step>0 then update public.posts p set audience=p_command->>'audience',version=p.version+1 where p.post_id=post returning * into now_is;end if;
 return member_internal.remember(mine.actor_id,'change_audience',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','change_audience','postId',post,'postVersion',now_is.version));
end $$;

-- Oldest first, fifty a page. A comment that this reader doesn't find keeps its place, without a word on why, only while one that they
-- do find answers it. They are other people's words, so the age is always asked. The place of the next page is the id of a comment that
-- this reader finds here or that keeps its place for them. Any other id is refused like one that is not there, or it would tell that it is. The answer names its post, for the route to check.
create function public.read_comments(p_post_id uuid,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;most constant integer:=50;answer jsonb;
begin
 if p_post_id is null or p_after !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not member_internal.post_opens(mine.actor_id,p_post_id,false) or (not member_internal.can_see(mine.actor_id,'post',p_post_id)
  and not exists(select 1 from member_internal.comments_for(mine.actor_id,p_post_id))) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 with mine_to_read as materialized (select * from member_internal.comments_for(mine.actor_id,p_post_id)),
  places as (select r.*,true shown from mine_to_read r union all
   select c.*,false from public.comments c where c.comment_id in (select r.reply_to from mine_to_read r) and not exists(select 1 from mine_to_read r where r.comment_id=c.comment_id)),
  start as (select l.written_at,l.comment_id from places l where l.comment_id=p_after::uuid),
  found as (select * from places l where p_after is null or (l.written_at,l.comment_id)>(select s.written_at,s.comment_id from start s) order by l.written_at,l.comment_id limit most+1),
  page as (select * from found f order by f.written_at,f.comment_id limit most)
 select case when p_after is null or exists(select 1 from start) then jsonb_build_object('postId',p_post_id,'rows',(select coalesce(jsonb_agg(case when g.shown then jsonb_build_object('state','shown','commentId',g.comment_id,'author',member_internal.person(g.author_member_id),
    'isMine',g.author_member_id=mine.member_id,'text',g.text,'replyTo',g.reply_to,'at',member_internal.moment(g.written_at),'likes','{"count":0,"mine":false}'::jsonb)
   else jsonb_build_object('state','gone','commentId',g.comment_id) end order by g.written_at,g.comment_id),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select g.comment_id from page g order by g.written_at desc,g.comment_id desc limit 1) end) end into answer;
 if answer is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 return member_internal.safety_answer('comments',answer);
end $$;

alter table public.comments enable row level security;
revoke all on public.comments from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.add_comment(uuid,jsonb),public.delete_comment(uuid,jsonb),public.change_audience(uuid,jsonb),public.read_comments(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.add_comment(uuid,jsonb),public.delete_comment(uuid,jsonb),public.change_audience(uuid,jsonb),public.read_comments(uuid,text) to authenticated;
notify pgrst,'reload schema';
