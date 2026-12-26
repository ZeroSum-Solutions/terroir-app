-- 0203: reports. Anybody who joined can report what they were shown, before anybody can post. The contract is
-- src/domains/pilot/safety/port.ts. What moderators do with a report comes with 0204.
-- Additive. Requires 0202.
--
-- An item is a kind and an id. A report keeps a copy of it, taken by the server, so that a later change or a deletion
-- hides nothing from a moderator. A report never hides anything, however many there are, and is never changed.
--
-- Refusals: those of 0199 to 0202, none of its own. Here SAFETY_NOT_FOUND is the one answer for what is missing, deleted or
-- hidden, and for what its kind keeps from this person (could_open). A profile that nobody may open can still be reported.
do $$begin
 if to_regprocedure('member_internal.change_follow(uuid,text,uuid,boolean)') is null then
  raise exception using errcode='55000',message='MEMBER_REPORTS_REQUIRES_0202';end if;
end $$;

insert into public.write_allowances(action,hourly) values('report',20);

-- What a person writes: 1 to p_most characters, not only white space, line breaks but no other control character.
create function member_internal.words_ok(p text,p_most integer) returns boolean language sql immutable set search_path='' as $$
 select coalesce(char_length(p)<=p_most and p ~ '[^[:space:]]' and (select not bool_or((ascii(c)<32 and ascii(c)<>10) or ascii(c) between 127 and 159) from unnest(string_to_array(p,null)) c),false) $$;

-- One report with a copy of the item as it was: its words, its photos as item_photos_for_report answers them, and who
-- wrote it or last changed it. digest tells versions apart. number is the item's own count, from 1.
create table public.content_reports (
 report_id uuid primary key default gen_random_uuid(),
 kind text not null check(kind ~ '^[a-z][a-z_]{2,40}$'),
 item_id uuid not null,
 number integer not null check(number>0),
 reporter_actor_id uuid not null references public.actors(id) on delete restrict,
 author_actor_id uuid references public.actors(id) on delete restrict,
 author_member_id uuid references public.member_profiles(member_id) on delete restrict,
 shared boolean not null,
 reason text not null check(reason in ('spam','harassment','hate','threat','sexual','minor','private_details','impersonation','false_wine','other')),
 note text check(note is null or member_internal.words_ok(note,1000)),
 item_text text not null,
 photos jsonb not null check(jsonb_typeof(photos)='array'),
 photo_ids uuid[] not null,
 digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 unique(kind,item_id,number),
 check((author_actor_id is null)=(author_member_id is null)),
 check(reason<>'other' or note is not null)
);
create index content_reports_reporter_idx on public.content_reports(reporter_actor_id,created_at desc,report_id);
create index content_reports_author_idx on public.content_reports(author_actor_id);
create index content_reports_member_idx on public.content_reports(author_member_id);
create index content_reports_photos_idx on public.content_reports using gin(photo_ids);

create trigger content_reports_immutable before update or delete on public.content_reports for each row execute function member_internal.append_only();

-- One item, or no row when it never existed or its kind has no tables yet. A migration that adds a kind replaces this to
-- add it. shared: nobody in particular answers for it, such as a wine page; the author is then whoever changed it last.
-- photos is what item_photos_for_report answers.
create function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item $$;

-- Whether this person could open the item if no block, missing follow or withdrawn consent stood in between: the writer can
-- cause each of those. A kind with a rule of its own, such as a message or a private club, adds that rule, so an outsider
-- can't report what they were never shown. A handle and a name also reach people who can't open the profile.
create function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$ select p_kind='member_profile' $$;

-- Whether a moderator hid the item, and how many of its reports a decision has closed: those numbered 1 to this. Nobody
-- can decide anything yet; 0204 replaces both.
create function member_internal.is_hidden(p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$ select false $$;
create function member_internal.reports_closed(p_kind text,p_item uuid) returns integer
language sql stable security definer set search_path='' as $$ select 0 $$;

-- Every command on one item takes this after the account lock.
create function member_internal.lock_item(p_kind text,p_item uuid) returns void
language sql volatile security definer set search_path='' as $$
 select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_item:'||p_kind||':'||p_item,202)) $$;

-- It needs a current age answer, but no consent and no switch that is on, and a suspended person may report too. One open report per person and version of an
-- item, and three per person and item: one more answers 'unchanged' with the newest that waits, and uses no allowance.
create function public.report_content(p_operation_key uuid,p_kind text,p_item uuid,p_reason text,p_note text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;f record;made public.content_reports%rowtype;same boolean;waiting integer;version_digest text;outcome text:='unchanged';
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
 perform member_internal.lock_item(p_kind,p_item);
 select * into f from member_internal.item_facts(p_kind,p_item);
 if not found then raise exception using errcode='42501',message='SAFETY_NOT_FOUND';end if;
 if not f.shared and f.author_actor_id=mine.actor_id then raise exception using errcode='22023',message='SAFETY_SELF';end if;
 if f.deleted or member_internal.is_hidden(p_kind,p_item) or not member_internal.could_open(mine.actor_id,p_kind,p_item) then raise exception using errcode='42501',message='SAFETY_NOT_FOUND';end if;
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

alter table public.content_reports enable row level security;
revoke all on public.content_reports from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.report_content(uuid,text,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.report_content(uuid,text,uuid,text,text) to authenticated;
notify pgrst,'reload schema';
