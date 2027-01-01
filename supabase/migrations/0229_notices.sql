-- 0229: notices: who did what to which thing. The contract is NOTICES in src/domains/pilot/inbox/port.ts, and its table of kinds is NOTICE_KINDS in
-- inbox/rules.ts: notice_rule is the same table, held to it by the suite's rows. Requires 0228. Additive: two tables, two triggers, two
-- functions for `authenticated`. It replaces change_follow (0202) and add_comment (0214), which now give notices, and read_inbox_counts
-- (0216), which now counts them. The other lanes give theirs in their own migrations. What was done before gives none.
--
-- ANOTHER NAME than the port's: it asks for read_my_notices, and that is the list of a moderator's decisions since 0207. This is read_inbox_notices.
--
-- A notice never holds a word that somebody wrote. The list asks for each one, on every read, whether its thing can be seen and its person be named.
-- That costs about two milliseconds each, so a read asks about 200 at most (shown_notices): a page can have fewer rows than fifty, or none, and still
-- lead on, and a count can leave out what lies below 200 that are new and can't be shown. `next` is the time and the id of a row, also of one that was left out.
-- LOCKS. notify, forget_notice, mark_notices_seen and a closing profile take one lock for each reader (lock_notices), after all their other locks
-- and in the order of the member ids. Only then do they look at the profile and the time. So nothing arrives behind a mark, or after a closing.
-- A command that gives notices does it last of all. Both triggers have to fire last, and triggers fire in the order of their names. No other trigger
-- on those two tables may give or forget a notice: with this one it would take two locks out of order. A later lane adds its own to end_notices,
-- which then takes the locks of everybody concerned at once, before the first.
-- Refusals of the two functions (SQLSTATE, message): 22023 INBOX_REQUEST_INVALID, and those of 0199 to 0206. notify raises 23514
-- NOTICE_DOES_NOT_FIT for ids that its kind doesn't take. That is a fault of the calling function, never an answer to a person.
do $$begin
 if to_regprocedure('public.correct_personal_wine_year(uuid,jsonb)') is null then
  raise exception using errcode='55000',message='NOTICES_REQUIRES_0228';end if;
end $$;

-- by_whom: is the reader told who it was. again: does giving it again make it new again. about and opens: the kind of each id, null for none.
create function member_internal.notice_rule(p_kind text,out by_whom text,out again text,out about text,out opens text) returns record
language sql immutable set search_path='' as $$
 select r.by_whom,r.again,r.about,r.opens from (values
  ('followed','named','never',null,null),
  ('follow_asked','named','hourly',null,null),
  ('follow_accepted','named','hourly',null,null),
  ('post_commented','named','never','comment','post'),
  ('comment_replied','named','never','comment','post'),
  ('post_liked','named','never','post','post'),
  ('comment_liked','named','never','comment','post'),
  ('club_invited','unnamed','hourly','club','club'),
  ('club_asked','unnamed','hourly','club','club'),
  ('club_role','unnamed','hourly','club','club'),
  ('club_let_in','nobody','always','club','club'),
  ('event_moved','nobody','always','club_event','club_event'),
  ('event_cancelled','nobody','always','club_event','club_event'),
  ('event_seat','nobody','always','club_event','club_event'),
  ('producer_invite','nobody','hourly','producer_page','producer_page'),
  ('producer_claim','nobody','always','producer_page','producer_page'),
  ('enquiry_received','unnamed','hourly','listing','listing'),
  ('offer_received','unnamed','hourly','listing','listing'),
  ('offer_accepted','nobody','always','listing','listing'),
  ('offer_declined','nobody','always','listing','listing'),
  ('offer_closed','nobody','always','listing','listing'),
  ('agreement_ended','nobody','always','listing','listing'),
  ('listing_flagged','nobody','always','listing','listing')
 ) r(kind,by_whom,again,about,opens) where r.kind=p_kind $$;
create function member_internal.notice_fits(p_kind text,p_by boolean,p_about boolean,p_opens boolean) returns boolean language sql immutable set search_path='' as $$
 select coalesce((r.by_whom<>'nobody')=p_by and (r.about is not null)=p_about and (r.opens is not null)=p_opens,false) from member_internal.notice_rule(p_kind) r $$;

-- One row for each reader, person, kind and thing, for good. taken_back: the reader had seen it, and then the person took it back.
create table public.notices (
 notice_id uuid primary key default gen_random_uuid(),
 to_id uuid not null references public.member_profiles(member_id) on delete restrict,
 by_id uuid references public.member_profiles(member_id) on delete restrict,
 kind text not null,
 about_id uuid,
 opens_id uuid,
 at timestamptz not null,
 taken_back boolean not null default false,
 check(by_id<>to_id),
 constraint notices_fit_check check(member_internal.notice_fits(kind,by_id is not null,about_id is not null,opens_id is not null)),
 constraint notices_once_key unique nulls not distinct(to_id,kind,about_id,by_id)
);
create index notices_list_idx on public.notices(to_id,at desc,notice_id desc) where not taken_back;
create index notices_by_idx on public.notices(by_id);
-- How far somebody has seen theirs.
create table public.notice_marks (
 member_id uuid primary key references public.member_profiles(member_id) on delete restrict,
 seen_to timestamptz not null
);

create function member_internal.notices_seen_to(p_member uuid) returns timestamptz language sql stable security definer set search_path='' as $$
 select coalesce((select m.seen_to from public.notice_marks m where m.member_id=p_member),'-infinity') $$;
create function member_internal.lock_notices(p_members uuid[]) returns void language plpgsql volatile security definer set search_path='' as $$
declare m uuid;
begin
 for m in select distinct x from unnest(p_members) x order by x loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('member_notices:'||m,229));end loop;
end $$;

-- p_by is who did it, also where the reader is not told. It does nothing, and says nothing, for oneself, across a block, for
-- somebody who muted that person, and for a closed profile. A kind of thing that nothing here knows yet has no switch, and can_see would stop at it.
create function member_internal.notify(p_to uuid,p_by uuid,p_kind text,p_about uuid,p_opens uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare rule record;reader uuid;giver uuid;now_is timestamptz;
begin
 select * into rule from member_internal.notice_rule(p_kind);
 if p_to is null or not member_internal.notice_fits(p_kind,p_by is not null,p_about is not null,p_opens is not null)
 or (rule.about is not null and not exists(select 1 from public.surface_switches w where w.kind=rule.about)) then
  raise exception using errcode='23514',message='NOTICE_DOES_NOT_FIT';end if;
 perform member_internal.lock_notices(array[p_to]);
 select p.actor_id into reader from public.member_profiles p where p.member_id=p_to and p.closed_at is null;
 if not found then return;end if;
 if p_by is not null then
  select p.actor_id into giver from public.member_profiles p where p.member_id=p_by;
  if giver=reader or member_internal.blocked_between(reader,giver) or member_internal.has_muted(reader,giver) then return;end if;
 end if;
 -- Later than every other one of this reader and than their mark, also when the clock went back.
 now_is:=greatest(clock_timestamp(),(select max(n.at) from public.notices n where n.to_id=p_to and not n.taken_back)+interval '1 microsecond',
  member_internal.notices_seen_to(p_to)+interval '1 microsecond');
 insert into public.notices as n(to_id,by_id,kind,about_id,opens_id,at) values(p_to,p_by,p_kind,p_about,p_opens,now_is)
 on conflict on constraint notices_once_key do update set taken_back=false,
  at=case when rule.again='always' or (rule.again='hourly' and excluded.at>=n.at+interval '1 hour') then excluded.at else n.at end;
end $$;
-- What the reader had not seen is deleted, so that giving it again is new. The rest waits for notify to bring it back with its time.
create function member_internal.forget_notice(p_to uuid,p_by uuid,p_kind text,p_about uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare gone public.notices%rowtype;
begin
 perform member_internal.lock_notices(array[p_to]);
 select * into gone from public.notices n where n.to_id=p_to and n.by_id is not distinct from p_by and n.kind=p_kind and n.about_id is not distinct from p_about;
 if gone.at>member_internal.notices_seen_to(p_to) then delete from public.notices n where n.notice_id=gone.notice_id;
 else update public.notices n set taken_back=true where n.notice_id=gone.notice_id and not n.taken_back;end if;
end $$;
-- A follow ended, whatever state it was in.
create function member_internal.forget_follow(p_follower uuid,p_followed uuid) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 perform member_internal.lock_notices(array[p_follower,p_followed]);
 perform member_internal.forget_notice(p_followed,p_follower,'followed',null);
 perform member_internal.forget_notice(p_followed,p_follower,'follow_asked',null);
 perform member_internal.forget_notice(p_follower,p_followed,'follow_accepted',null);
end $$;

-- A block ends the follows between two people, and a profile that closes takes the notices to it along. Those by it are left out by the list.
create function member_internal.end_notices() returns trigger language plpgsql security definer set search_path='' as $$
declare pair uuid[];
begin
 if tg_table_name='member_blocks' then
  pair:=array(select p.member_id from public.member_profiles p where p.actor_id in (new.blocker_actor_id,new.blocked_actor_id) and p.closed_at is null);
  if cardinality(pair)=2 then perform member_internal.forget_follow(pair[1],pair[2]);perform member_internal.forget_follow(pair[2],pair[1]);end if;
 else
  perform member_internal.lock_notices(array[new.member_id]);
  delete from public.notices n where n.to_id=new.member_id;
  delete from public.notice_marks m where m.member_id=new.member_id;
 end if;
 return null;
end $$;
create trigger member_blocks_zz_notices_trg after insert on public.member_blocks for each row execute function member_internal.end_notices();
create trigger member_profiles_zz_notices_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_notices();

-- 0202's, with the notices of a follow.
create or replace function member_internal.change_follow(p_key uuid,p_kind text,p_member_id uuid,p_accept boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb:=jsonb_build_array(p_member_id,p_accept);prior jsonb;access text;open_to text;was text;stands text;answer jsonb;
begin
 if p_key is null or p_member_id is null or coalesce(p_kind not in ('follow','unfollow','answer_follow','remove_follower'),true)
  or (p_kind='answer_follow' and p_accept is null) then
  raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('PEOPLE',mine.actor_id,p_kind,p_key,req);
 if prior is not null then return prior;end if;
 perform member_internal.lock_pair(mine.actor_id,p_member_id);
 if p_kind='follow' or p_accept then perform member_internal.assert_can_act(mine.actor_id,p_kind,null);end if;
 if p_kind='follow' then
  if p_member_id=mine.member_id then raise exception using errcode='22023',message='PEOPLE_SELF';end if;
  access:=member_internal.profile_access(mine.actor_id,p_member_id);
  if access is null then raise exception using errcode='42501',message='PEOPLE_NOT_FOUND';end if;
  select p.audience into open_to from public.member_profiles p where p.member_id=p_member_id;
  select f.state into was from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p_member_id;
  insert into public.member_follows as f(follower_id,followed_id,state)
   values(mine.member_id,p_member_id,case when open_to in ('everyone','members') then 'yes' else 'requested' end)
   on conflict (follower_id,followed_id) do update set state='yes',since=excluded.since where f.state='requested' and excluded.state='yes' returning f.state into stands;
 elsif p_kind='unfollow' then
  delete from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p_member_id;
 elsif p_kind='remove_follower' then
  delete from public.member_follows f where f.follower_id=p_member_id and f.followed_id=mine.member_id;
 else
  if p_accept then update public.member_follows f set state='yes',since=clock_timestamp() where f.follower_id=p_member_id and f.followed_id=mine.member_id and f.state='requested';
  else delete from public.member_follows f where f.follower_id=p_member_id and f.followed_id=mine.member_id and f.state='requested';end if;
  if not found then raise exception using errcode='PT409',message='PEOPLE_REQUEST_GONE';end if;
 end if;
 answer:=member_internal.remember(mine.actor_id,p_kind,p_key,req,jsonb_build_object('version',1,'kind',p_kind,'memberId',p_member_id,
  'relation',member_internal.relation(mine.actor_id,p_member_id)));
 if p_kind='answer_follow' then
  perform member_internal.lock_notices(array[mine.member_id,p_member_id]);
  perform member_internal.forget_notice(mine.member_id,p_member_id,'follow_asked',null);
  if p_accept then perform member_internal.notify(p_member_id,mine.member_id,'follow_accepted',null,null);end if;
 elsif stands is not null then
  if was='requested' then perform member_internal.forget_notice(p_member_id,mine.member_id,'follow_asked',null);end if;
  perform member_internal.notify(p_member_id,mine.member_id,case stands when 'yes' then 'followed' else 'follow_asked' end,null,null);
 elsif p_kind='unfollow' then perform member_internal.forget_follow(mine.member_id,p_member_id);
 elsif p_kind='remove_follower' then perform member_internal.forget_follow(p_member_id,mine.member_id);end if;
 return answer;
end $$;

-- 0214's, with the notices of a comment.
create or replace function public.add_comment(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;post uuid;answered uuid;made uuid;answer jsonb;told record;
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
 answer:=member_internal.remember(mine.actor_id,'add_comment',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_comment','postId',post,'commentId',made));
 -- The author of the comment it answers, and the author of the post when that is somebody else. Not who was shut out of the post meanwhile.
 for told in select t.member_id,t.kind from (select c.author_member_id member_id,'comment_replied' kind from public.comments c where c.comment_id=answered
   union all select p.author_member_id,'post_commented' from public.posts p where p.post_id=post and not exists(select 1 from public.comments c where c.comment_id=answered and c.author_member_id=p.author_member_id)) t
  join public.member_profiles m on m.member_id=t.member_id where member_internal.can_see(m.actor_id,'comment',made) order by t.member_id loop
  perform member_internal.notify(told.member_id,mine.member_id,told.kind,made,post);
 end loop;
 return answer;
end $$;

-- What may be shown now of the notices to somebody, the newest first, and from where to go on when there may be more. A block or a mute after the
-- fact counts only where the person is named: it would tell who it was. Each row that it asks about is one of the 200. A deleted comment, and
-- a further row by somebody who was left out already, costs no question and isn't counted.
create function member_internal.shown_notices(p_reader uuid,p_to uuid,p_before timestamptz,p_before_id uuid,p_since timestamptz,p_most integer,out ones public.notices[],out more text)
language plpgsql stable security definer set search_path='' as $$
declare n public.notices%rowtype;last public.notices%rowtype;rule record;giver text;fine text[]:='{}';left_out text[]:='{}';asked integer:=0;
begin
 ones:='{}';
 for n in select x.* from public.notices x where x.to_id=p_to and not x.taken_back and x.at>p_since
   and (x.at,x.notice_id)<(coalesce(p_before,'infinity'),coalesce(p_before_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'))
   and not exists(select 1 from public.comments c where c.comment_id=x.about_id and c.deleted_at is not null) order by x.at desc,x.notice_id desc loop
  select * into rule from member_internal.notice_rule(n.kind);
  giver:=n.by_id||rule.by_whom;
  continue when giver=any(left_out);
  if asked=200 then more:=member_internal.moment(last.at)||' '||last.notice_id;return;end if;
  asked:=asked+1;last:=n;
  if giver is not null and giver<>all(fine) then
   if exists(select 1 from public.member_profiles p where p.member_id=n.by_id and p.closed_at is null and (rule.by_whom<>'named' or not member_internal.blocked_between(p_reader,p.actor_id)
     and not member_internal.has_muted(p_reader,p.actor_id) and member_internal.person(p.member_id)->>'state'='member')) then fine:=fine||giver;
   else left_out:=left_out||giver;continue;end if;
  end if;
  continue when rule.about is not null and not member_internal.can_see(p_reader,rule.about,n.about_id);
  if cardinality(ones)=p_most then more:=member_internal.moment(ones[p_most].at)||' '||ones[p_most].notice_id;return;end if;
  ones:=ones||n;
 end loop;
end $$;
create function public.read_inbox_notices(p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;seen timestamptz;page record;
begin
 select * into place from member_internal.inbox_place(p_after);
 mine:=member_internal.inbox_reader();seen:=member_internal.notices_seen_to(mine.member_id);
 select * into page from member_internal.shown_notices(mine.actor_id,mine.member_id,place.at,place.id,'-infinity',50);
 return member_internal.inbox_answer('notices',jsonb_build_object('rows',(select coalesce(jsonb_agg(jsonb_build_object('noticeId',g.notice_id,'kind',g.kind,
   'by',case when (member_internal.notice_rule(g.kind)).by_whom='named' then member_internal.person(g.by_id) end,
   'aboutId',g.about_id,'opensId',g.opens_id,'at',member_internal.moment(g.at),'isNew',g.at>seen) order by g.at desc,g.notice_id desc),'[]') from unnest(page.ones) g),'next',page.more));
end $$;
-- Keeps no key, as mark_chat_seen: doing it twice changes nothing.
create function public.mark_notices_seen(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;until timestamptz;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','until'] or p_command-array['kind','until']<>'{}'
 or p_command->'kind'<>'"notices_seen"' or jsonb_typeof(p_command->'until')<>'string' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 begin until:=(p_command->>'until')::timestamptz;exception when data_exception then null;end;
 if member_internal.moment(until) is distinct from p_command->>'until' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 perform member_internal.hold_profile(mine.member_id);
 perform member_internal.lock_notices(array[mine.member_id]);
 until:=least(until,greatest(clock_timestamp(),(select max(n.at) from public.notices n where n.to_id=mine.member_id and not n.taken_back)));
 insert into public.notice_marks as m(member_id,seen_to) values(mine.member_id,until) on conflict(member_id) do update set seen_to=excluded.seen_to where m.seen_to<excluded.seen_to;
 return jsonb_build_object('version',1,'operationKey',p_operation_key,'replayed',false,'kind','notices_seen','outcome',case when found then 'done' else 'unchanged' end);
end $$;
-- 0216's, with the new notices.
create or replace function public.read_inbox_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.inbox_reader();
begin
 return member_internal.inbox_answer('counts',jsonb_build_object('me',mine.member_id,
  'notices',(select cardinality(s.ones) from member_internal.shown_notices(mine.actor_id,mine.member_id,null,null,member_internal.notices_seen_to(mine.member_id),100) s),
  'chats',(select count(*) from (select 1 from member_internal.listed_chats(mine,false) l where member_internal.unread(mine,l.chat_id)>0 limit 100) x),
  'requests',(select count(*) from (select 1 from member_internal.listed_chats(mine,true) limit 100) x)));
end $$;

alter table public.notices enable row level security;
alter table public.notice_marks enable row level security;
revoke all on public.notices,public.notice_marks from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.read_inbox_notices(text),public.mark_notices_seen(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.read_inbox_notices(text),public.mark_notices_seen(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
