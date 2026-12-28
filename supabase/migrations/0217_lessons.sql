-- 0217: lessons by Terroir itself: written, read, finished. The contract is src/domains/pilot/learn/port.ts. Not here yet: lessons by a
-- producer page. There are no producer pages, so a command that names one is LEARN_NOT_AUTHOR. Additive: three tables, one trigger on
-- member_profiles, five functions.
-- Requires 0216. Replaces 0216's item_facts, can_see, could_open and is_party, which learn the kind `lesson`.
--
-- WHO WRITES. Whoever holds a moderator's grant writes for Terroir and may change every lesson of Terroir's. No answer says who did.
-- WHO READS. Everyone, also a visitor, through public_lessons after the server's age check. A removed or hidden lesson is not found.
-- A VERSION never changes. Removing a lesson wipes the words, notes and wines of all its versions for good; the rows stay.
-- PROGRESS belongs to the member id, so it is there after every new sign-in. A PROFILE THAT CLOSES, by any path, deletes it.
-- LOCKS: the account, one's own profile, the moderator's grant, the lesson, the person (assert_can_act).
--
-- Refusals (SQLSTATE, message): 22023 LEARN_REQUEST_INVALID, 23505 LEARN_KEY_CONFLICT, 42501 LEARN_NOT_FOUND and LEARN_NOT_AUTHOR,
-- PT409 LEARN_LESSON_CHANGED, PT422 LEARN_SOURCE_NEEDED and LEARN_WINE_NOT_FOUND, and those of 0199 to 0206.
do $$begin
 if to_regprocedure('public.read_chat(uuid,text)') is null then
  raise exception using errcode='55000',message='LESSONS_REQUIRES_0216';end if;
end $$;

-- One line (`line` of the port), or words with line breaks (`words`). Both trimmed, with a letter or a digit.
create function member_internal.lesson_text_ok(p jsonb,p_most integer,p_line boolean) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p)='string' and char_length(p#>>'{}')<=p_most and p#>>'{}' ~ '[[:alnum:]]'
  and p#>>'{}' !~ '^[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]|[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$'
  and case when p_line then p#>>'{}' !~ '[\u0001-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0\ufff9-\ufffb]'
   else p#>>'{}' !~ '[\u0001-\u0009\u000b-\u001f\u007f-\u009f]' end,false) $$;
create function member_internal.keys_are(p jsonb,p_keys text[]) returns boolean language sql immutable set search_path='' as $$
 select case when jsonb_typeof(p)='object' then p ?& p_keys and p-p_keys='{}' else false end $$;
create function member_internal.uuid_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(p::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',false) $$;
-- A whole number from 1 to a million, written without a point or an exponent.
create function member_internal.version_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when p::text ~ '^[1-9][0-9]{0,6}$' then p::text::integer<=1000000 end,false) $$;
-- `lessonContentSchema`. No source at all passes here: that has its own refusal.
create function member_internal.lesson_content_ok(p jsonb) returns boolean language plpgsql immutable set search_path='' as $$
begin
 if not member_internal.keys_are(p,array['title','summary','sections','sources','wines']) or not member_internal.lesson_text_ok(p->'title',100,true)
  or not member_internal.lesson_text_ok(p->'summary',200,true) or jsonb_typeof(p->'sections')<>'array' or jsonb_typeof(p->'sources')<>'array'
  or jsonb_typeof(p->'wines')<>'array' then return false;end if;
 if jsonb_array_length(p->'sections') not between 1 and 8 or jsonb_array_length(p->'sources')>12 or jsonb_array_length(p->'wines')>12 then return false;end if;
 return not exists(select 1 from jsonb_array_elements(p->'sections') s where not (member_internal.keys_are(s,array['heading','text'])
    and member_internal.lesson_text_ok(s->'heading',80,true) and member_internal.lesson_text_ok(s->'text',2000,false)))
  and not exists(select 1 from jsonb_array_elements(p->'sources') s where not (member_internal.keys_are(s,array['title','by','url'])
    and member_internal.lesson_text_ok(s->'title',200,true) and member_internal.lesson_text_ok(s->'by',120,true)
    and (s->'url'='null' or (jsonb_typeof(s->'url')='string' and char_length(s->>'url')<=500
     and s->>'url' ~ '^https://[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*([/?#][!-~]*)?$'))))
  and not exists(select 1 from jsonb_array_elements(p->'wines') w where not (member_internal.keys_are(w,array['wineId','editionId'])
    and member_internal.uuid_ok(w->'wineId') and (w->'editionId'='null' or member_internal.uuid_ok(w->'editionId'))))
  and (select count(*)=count(distinct w) from jsonb_array_elements(p->'wines') w);
end $$;

-- Every lesson is Terroir's until producer pages exist. Their migration adds the page and its team.
create table public.lessons (
 lesson_id uuid primary key default gen_random_uuid(),
 author text not null default 'terroir' check(author='terroir'),
 published_at timestamptz not null default clock_timestamp(),
 removed_at timestamptz,
 removed_by uuid references public.member_profiles(member_id) on delete restrict,
 check((removed_at is null)=(removed_by is null))
);
create index lessons_newest_idx on public.lessons(published_at desc,lesson_id) where removed_at is null;
create index lessons_removed_by_idx on public.lessons(removed_by) where removed_by is not null;

-- `content` is the port's, with the wines as they stood at saving. Null once the lesson was removed.
create table public.lesson_versions (
 lesson_id uuid not null references public.lessons(lesson_id) on delete restrict,
 version integer not null check(version between 1 and 1000000),
 content jsonb check(content is null or (member_internal.lesson_content_ok(content) and jsonb_array_length(content->'sources')>0)),
 note text check(note is null or member_internal.lesson_text_ok(to_jsonb(note),300,true)),
 published_at timestamptz not null default clock_timestamp(),
 published_by uuid not null references public.member_profiles(member_id) on delete restrict,
 primary key(lesson_id,version),
 check(case when content is null or version=1 then note is null else note is not null end)
);
create index lesson_versions_published_by_idx on public.lesson_versions(published_by);

create table public.lesson_progress (
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 lesson_id uuid not null,
 version integer not null,
 finished_at timestamptz not null default clock_timestamp(),
 primary key(member_id,lesson_id),
 foreign key(lesson_id,version) references public.lesson_versions(lesson_id,version) on delete restrict
);
create index lesson_progress_latest_idx on public.lesson_progress(member_id,finished_at desc,lesson_id);
create index lesson_progress_version_idx on public.lesson_progress(lesson_id,version);

insert into public.surface_switches(kind,is_on) values('lesson',false);
insert into public.write_allowances(action,hourly) values('write_lesson',20);

create trigger lesson_versions_no_delete before delete on public.lesson_versions for each row execute function member_internal.append_only();
-- The one change a version can have: it is wiped.
create trigger lesson_versions_only_wiped before update on public.lesson_versions for each row
 when (new.content is not null or new.note is not null or (new.lesson_id,new.version,new.published_at,new.published_by) is distinct from (old.lesson_id,old.version,old.published_at,old.published_by))
 execute function member_internal.append_only();

create function member_internal.end_lesson_progress() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 delete from public.lesson_progress g where g.member_id=new.member_id;
 return null;
end $$;
create trigger member_profiles_end_lesson_progress_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_lesson_progress();

create function member_internal.lesson_newest(p_lesson uuid) returns setof public.lesson_versions
language sql stable security definer set search_path='' as $$
 select * from public.lesson_versions v where v.lesson_id=p_lesson order by v.version desc limit 1 $$;
-- The wines as they stand now, in their first order and without the doubles that merges make. What is hidden or gone is left out.
create function member_internal.lesson_wines_now(p_wines jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(d.wine order by d.i),'[]') from (select jsonb_build_object('wineId',n.wine_id,'editionId',n.edition_id) wine,min(e.i) i
  from jsonb_array_elements(p_wines) with ordinality e(w,i) cross join lateral member_internal.wine_now((e.w->>'wineId')::uuid,(e.w->>'editionId')::uuid) n group by 1) d $$;
-- The other part: those that wine_now doesn't answer for, as they were stored.
create function member_internal.lesson_wines_unseen(p_wines jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(e.w order by e.i),'[]') from jsonb_array_elements(p_wines) with ordinality e(w,i)
 where not exists(select 1 from member_internal.wine_now((e.w->>'wineId')::uuid,(e.w->>'editionId')::uuid)) $$;
create function member_internal.lesson_wine_names(p_wines jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(n.wine order by e.i) filter(where n.wine is not null),'[]') from jsonb_array_elements(member_internal.lesson_wines_now(p_wines)) with ordinality e(w,i)
  cross join lateral (select member_internal.name_wine((e.w->>'wineId')::uuid,(e.w->>'editionId')::uuid) wine) n $$;
-- The newest 20 notes, newest first.
create function member_internal.lesson_changes(p_lesson uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('version',v.version,'at',member_internal.moment(v.published_at),'note',v.note) order by v.version desc),'[]')
 from (select * from public.lesson_versions x where x.lesson_id=p_lesson and x.note is not null order by x.version desc limit 20) v $$;
-- All that a reader gets, for the moderation desk.
create function member_internal.lesson_words(v public.lesson_versions) returns text
language sql stable security definer set search_path='' as $$
 select case when v.content is null then '' else concat_ws(E'\n','Terroir',v.content->>'title',v.content->>'summary',
  (select string_agg((s->>'heading')||E'\n'||(s->>'text'),E'\n' order by i) from jsonb_array_elements(v.content->'sections') with ordinality x(s,i)),
  (select string_agg('Source: '||concat_ws(', ',s->>'title',s->>'by',s->>'url'),E'\n' order by i) from jsonb_array_elements(v.content->'sources') with ordinality x(s,i)),
  (select string_agg('Wine: '||concat_ws(', ',w->>'producer',w->>'name',replace(w->>'vintage','non_vintage','non-vintage')),E'\n' order by i)
   from jsonb_array_elements(member_internal.lesson_wine_names(v.content->'wines')) with ordinality x(w,i)),
  (select string_agg('Change: '||(c->>'note'),E'\n' order by i) from jsonb_array_elements(member_internal.lesson_changes(v.lesson_id)) with ordinality x(c,i))) end $$;

-- 0216's with lessons: shared, by whoever published the newest version.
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
 where p_kind='lesson' and l.lesson_id=p_item $$;

-- 0216's with lessons.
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
 if p_kind='message' then return member_internal.message_opens(p_viewer,p_item,false);end if;
 -- Everyone, whatever stands between them and the moderator who wrote it.
 if p_kind='lesson' then return exists(select 1 from public.lessons l where l.lesson_id=p_item and l.removed_at is null) and not member_internal.is_hidden('lesson',p_item);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

-- 0216's with lessons.
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item) when 'lesson' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false)
  when 'message' then member_internal.message_opens(p_actor,p_item,true) else false end $$;

-- 0216's with lessons: whoever published any version. A grant alone makes nobody a party, or nobody could judge one.
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment','message','lesson'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor)
  or (p_kind='message' and exists(select 1 from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id
   where t.message_id=p_item and p.actor_id=p_actor))
  or (p_kind='lesson' and exists(select 1 from public.lesson_versions v join public.member_profiles a on a.member_id=v.published_by where v.lesson_id=p_item and a.actor_id=p_actor));
end $$;

-- Who may write for Terroir. The write commands hold the grant as well.
create function member_internal.writes_for_terroir(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.moderator_grants g where g.actor_id=p_actor and g.revoked_at is null) $$;
create function member_internal.version_at(p_version integer,p_at timestamptz) returns jsonb language sql stable set search_path='' as $$
 select case when p_version is not null then jsonb_build_object('version',p_version,'at',member_internal.moment(p_at)) end $$;

-- Finishing shares nothing with anyone, so it asks no switch, consent, suspension or allowance.
create function public.save_lesson_progress(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare what text:=p_command->>'kind';answer text:='lesson_'||what;mine public.member_profiles%rowtype;prior jsonb;lesson uuid;wanted integer;kept public.lesson_progress%rowtype;did boolean:=false;result jsonb;
begin
 if p_operation_key is null or answer not in ('lesson_finish','lesson_unfinish') or not coalesce(member_internal.uuid_ok(p_command->'lessonId') and case what
   when 'finish' then member_internal.keys_are(p_command,array['kind','lessonId','version']) and member_internal.version_ok(p_command->'version')
   when 'unfinish' then member_internal.keys_are(p_command,array['kind','lessonId']) end,false) then raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('LEARN',mine.actor_id,answer,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 lesson:=(p_command->>'lessonId')::uuid;
 if what='finish' then
  wanted:=(p_command->>'version')::integer;
  if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
  if not member_internal.can_see(mine.actor_id,'lesson',lesson) then raise exception using errcode='42501',message='LEARN_NOT_FOUND';end if;
  if wanted>(select v.version from member_internal.lesson_newest(lesson) v) then raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 end if;
 -- A profile that closes at this moment goes first, or waits and then finds the row to delete.
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 if what='finish' then
  insert into public.lesson_progress as g(member_id,lesson_id,version) values(mine.member_id,lesson,wanted)
   on conflict(member_id,lesson_id) do update set version=excluded.version,finished_at=excluded.finished_at where g.version<excluded.version;
  did:=found;
  select * into kept from public.lesson_progress g where g.member_id=mine.member_id and g.lesson_id=lesson;
 else
  delete from public.lesson_progress g where g.member_id=mine.member_id and g.lesson_id=lesson;
  did:=found;
 end if;
 result:=jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',what,'lessonId',lesson,'outcome',case when did then 'done' else 'unchanged' end);
 if what='finish' then result:=result||jsonb_build_object('finished',member_internal.version_at(kept.version,kept.finished_at));end if;
 return member_internal.remember(mine.actor_id,answer,p_operation_key,p_command,result);
end $$;

-- Whoever may not write waits for no lesson, and gets one answer for every id. A producer page is nobody's yet.
create function public.write_lesson(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare what text:=p_command->>'kind';answer text:='lesson_'||what;mine public.member_profiles%rowtype;prior jsonb;lesson uuid;gone timestamptz;
 now_is public.lesson_versions%rowtype;body jsonb:=p_command->'content';missing jsonb;sent jsonb;unseen jsonb;kept jsonb;did boolean:=true;result jsonb;
begin
 if p_operation_key is null or answer not in ('lesson_publish','lesson_revise','lesson_remove') or not coalesce(case what
   when 'publish' then member_internal.keys_are(p_command,array['kind','author','content']) and member_internal.lesson_content_ok(body)
    and (p_command->'author'='{"kind":"terroir"}' or (member_internal.keys_are(p_command->'author',array['kind','pageId'])
     and p_command->'author'->'kind'='"producer"' and member_internal.uuid_ok(p_command->'author'->'pageId')))
   when 'revise' then member_internal.keys_are(p_command,array['kind','lessonId','expectedVersion','note','content']) and member_internal.uuid_ok(p_command->'lessonId')
    and member_internal.version_ok(p_command->'expectedVersion') and member_internal.lesson_text_ok(p_command->'note',300,true) and member_internal.lesson_content_ok(body)
   when 'remove' then member_internal.keys_are(p_command,array['kind','lessonId']) and member_internal.uuid_ok(p_command->'lessonId') end,false) then
  raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('LEARN',mine.actor_id,answer,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 perform 1 from public.moderator_grants g where g.actor_id=mine.actor_id and g.revoked_at is null for share;
 if not found or p_command->'author'->>'kind'='producer' then raise exception using errcode='42501',message='LEARN_NOT_AUTHOR';end if;
 if what<>'publish' then
  lesson:=(p_command->>'lessonId')::uuid;
  perform member_internal.lock_item('lesson',lesson);
  select l.removed_at into gone from public.lessons l where l.lesson_id=lesson;
  if not found then raise exception using errcode='42501',message='LEARN_NOT_AUTHOR';end if;
  select * into now_is from member_internal.lesson_newest(lesson);
 end if;
 if what='remove' then
  -- Held as a decision about the person holds it, so that a suspension which came meanwhile counts.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||mine.actor_id,202));
  if member_internal.is_suspended(mine.actor_id) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
  did:=gone is null;
  if did then
   update public.lessons l set removed_at=clock_timestamp(),removed_by=mine.member_id where l.lesson_id=lesson;
   update public.lesson_versions v set content=null,note=null where v.lesson_id=lesson;
  end if;
 else
  perform member_internal.assert_can_act(mine.actor_id,'write_lesson','lesson');
  if what='revise' then
   if not member_internal.can_see(mine.actor_id,'lesson',lesson) then raise exception using errcode='42501',message='LEARN_NOT_FOUND';end if;
   if now_is.version<>(p_command->>'expectedVersion')::integer then raise exception using errcode='PT409',message='LEARN_LESSON_CHANGED';end if;
  end if;
  if jsonb_array_length(body->'sources')=0 then raise exception using errcode='PT422',message='LEARN_SOURCE_NEEDED';end if;
  -- One statement, so that a wine hidden meanwhile is refused or kept, and never dropped between two looks.
  select member_internal.lesson_wines_unseen(body->'wines'),member_internal.lesson_wines_now(body->'wines'),
   member_internal.lesson_wines_unseen(now_is.content->'wines'),member_internal.lesson_wines_now(now_is.content->'wines') into missing,sent,unseen,kept;
  if missing<>'[]' then raise exception using errcode='PT422',message='LEARN_WINE_NOT_FOUND';end if;
  body:=jsonb_set(body,'{wines}',sent);
  if what='publish' then
   insert into public.lessons default values returning lesson_id into lesson;
   insert into public.lesson_versions(lesson_id,version,content,published_at,published_by)
    select l.lesson_id,1,body,l.published_at,mine.member_id from public.lessons l where l.lesson_id=lesson returning * into now_is;
  else
   -- The author was never shown a wine that is hidden now, so it stays, after those that were sent.
   body:=jsonb_set(body,'{wines}',jsonb_path_query_array(sent||unseen,'$[0 to 11]'));
   did:=body<>jsonb_set(now_is.content,'{wines}',kept||unseen);
   if did then insert into public.lesson_versions(lesson_id,version,content,note,published_by)
    values(lesson,now_is.version+1,body,p_command->>'note',mine.member_id) returning * into now_is;end if;
  end if;
 end if;
 result:=jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',what,'lessonId',lesson,'outcome',case when did then 'done' else 'unchanged' end);
 if what<>'remove' then result:=result||jsonb_build_object('published',member_internal.version_at(now_is.version,now_is.published_at));end if;
 return member_internal.remember(mine.actor_id,answer,p_operation_key,p_command,result);
end $$;

-- What every row about a lesson has. The first version's time orders the lists.
create function member_internal.lesson_head(l public.lessons,v public.lesson_versions) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('lessonId',l.lesson_id,'author',jsonb_build_object('kind',l.author),'version',v.version,
  'publishedAt',member_internal.moment(l.published_at),'changedAt',member_internal.moment(v.published_at)) $$;
-- `lessons` and `lesson`, for a member or, without one, for a visitor.
create function member_internal.lessons_view(p_reader public.member_profiles,p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=50;mark record;wine uuid;vintage uuid;ids uuid[];answer jsonb;
begin
 -- First, because taking keys from a number, a string or a boolean is an error of its own.
 if jsonb_typeof(p_query) is distinct from 'object' then raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 if p_query->'view'='"lesson"' and member_internal.keys_are(p_query,array['view','id']) and member_internal.uuid_ok(p_query->'id') then
  select member_internal.lesson_head(l,v)||(v.content-'wines')||jsonb_build_object('wines',member_internal.lesson_wine_names(v.content->'wines'),'changes',member_internal.lesson_changes(l.lesson_id),
    'mine',case when p_reader.member_id is not null then jsonb_build_object('finished',member_internal.version_at(g.version,g.finished_at),'canChange',member_internal.writes_for_terroir(p_reader.actor_id)) end)
   into answer from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v
    left join public.lesson_progress g on g.lesson_id=l.lesson_id and g.member_id=p_reader.member_id
   where l.lesson_id=(p_query->>'id')::uuid and l.removed_at is null and not member_internal.is_hidden('lesson',l.lesson_id);
  if answer is null then raise exception using errcode='42501',message='LEARN_NOT_FOUND';end if;
  return member_internal.safety_answer('lesson',answer);
 end if;
 if not coalesce(p_query->'view'='"lessons"' and p_query-array['view','wineId','editionId','after']='{}' and (not p_query ? 'after' or jsonb_typeof(p_query->'after')='string')
  and (not p_query ? 'wineId' or member_internal.uuid_ok(p_query->'wineId')) and (not p_query ? 'editionId' or (p_query ? 'wineId' and member_internal.uuid_ok(p_query->'editionId'))),false) then
  raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 mark:=member_internal.page_after('LEARN',p_query->>'after');
 -- Every id that a lesson can name this wine by. None when the page or the vintage is hidden or not there.
 if p_query ? 'wineId' then
  select n.wine_id,n.edition_id into wine,vintage from member_internal.wine_now((p_query->>'wineId')::uuid,(p_query->>'editionId')::uuid) n;
  ids:=member_internal.wine_ids(wine);
 end if;
 with found as (select l,v,l.published_at,l.lesson_id from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v
   where l.removed_at is null and l.published_at<=mark.at and (l.published_at<mark.at or l.lesson_id>mark.id) and not member_internal.is_hidden('lesson',l.lesson_id)
    and (ids is null or exists(select 1 from jsonb_array_elements(v.content->'wines') w cross join lateral member_internal.wine_now((w->>'wineId')::uuid,(w->>'editionId')::uuid) n
     where (w->>'wineId')::uuid=any(ids) and (vintage is null or n.edition_id is null or n.edition_id=vintage)))
   order by l.published_at desc,l.lesson_id limit most+1),
  page as (select * from found f order by f.published_at desc,f.lesson_id limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.lesson_head(p.l,p.v)||jsonb_build_object('title',(p.v).content->'title','summary',(p.v).content->'summary',
    'finished',member_internal.version_at(g.version,g.finished_at)) order by p.published_at desc,p.lesson_id),'[]')
    from page p left join public.lesson_progress g on g.lesson_id=p.lesson_id and g.member_id=p_reader.member_id),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(p.published_at,p.lesson_id) from page p order by p.published_at,p.lesson_id desc limit 1) end) into answer;
 return member_internal.safety_answer('lessons',answer);
end $$;

create function public.read_lessons(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();
begin
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.lessons_view(mine,p_query);
end $$;
-- For the app server only, after it checked the visitor's age. The server puts in the account that is signed in.
create function public.public_lessons(p_query jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 select member_internal.lessons_view(null,p_query)||'{"accountId":null}' $$;

-- `finished` and `authoring`: the member's own, without an age answer.
create function public.read_my_lessons(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=50;mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;writes boolean;answer jsonb;
begin
 if jsonb_typeof(p_query) is distinct from 'object' then raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 if not coalesce(p_query->'view' in ('"finished"','"authoring"') and p_query-array['view','after']='{}' and (not p_query ? 'after' or jsonb_typeof(p_query->'after')='string'),false) then
  raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 mark:=member_internal.page_after('LEARN',p_query->>'after');
 if p_query->>'view'='finished' then
  with found as (select g.* from public.lesson_progress g where g.member_id=mine.member_id and g.finished_at<=mark.at and (g.finished_at<mark.at or g.lesson_id>mark.id)
    order by g.finished_at desc,g.lesson_id limit most+1),
   page as (select * from found f order by f.finished_at desc,f.lesson_id limit most)
  select jsonb_build_object('rows',(select coalesce(jsonb_agg(jsonb_build_object('lessonId',p.lesson_id,'finished',member_internal.version_at(p.version,p.finished_at),
     'lesson',(select jsonb_build_object('author',jsonb_build_object('kind',l.author),'title',v.content->'title','version',v.version)
      from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v where l.lesson_id=p.lesson_id and member_internal.can_see(mine.actor_id,'lesson',l.lesson_id)))
     order by p.finished_at desc,p.lesson_id),'[]') from page p),
   'next',case when (select count(*) from found)>most then (select member_internal.page_mark(p.finished_at,p.lesson_id) from page p order by p.finished_at,p.lesson_id desc limit 1) end) into answer;
  return member_internal.safety_answer('finished',answer);
 end if;
 writes:=member_internal.writes_for_terroir(mine.actor_id);
 with found as (select l,v,l.published_at,l.lesson_id from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v
   where writes and l.removed_at is null and l.published_at<=mark.at and (l.published_at<mark.at or l.lesson_id>mark.id) order by l.published_at desc,l.lesson_id limit most+1),
  page as (select * from found f order by f.published_at desc,f.lesson_id limit most)
 select jsonb_build_object('authors',case when writes then '[{"kind":"terroir"}]'::jsonb else '[]' end,
  'rows',(select coalesce(jsonb_agg(member_internal.lesson_head(p.l,p.v)||jsonb_build_object('title',case when not member_internal.is_hidden('lesson',p.lesson_id) then (p.v).content->'title' end)
    order by p.published_at desc,p.lesson_id),'[]') from page p),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(p.published_at,p.lesson_id) from page p order by p.published_at,p.lesson_id desc limit 1) end) into answer;
 return member_internal.safety_answer('authoring',answer);
end $$;

alter table public.lessons enable row level security;
alter table public.lesson_versions enable row level security;
alter table public.lesson_progress enable row level security;
revoke all on public.lessons,public.lesson_versions,public.lesson_progress from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.save_lesson_progress(uuid,jsonb),public.write_lesson(uuid,jsonb),public.read_lessons(jsonb),public.read_my_lessons(jsonb),public.public_lessons(jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.save_lesson_progress(uuid,jsonb),public.write_lesson(uuid,jsonb),public.read_lessons(jsonb),public.read_my_lessons(jsonb) to authenticated;
grant execute on function public.public_lessons(jsonb) to service_role;
notify pgrst,'reload schema';
