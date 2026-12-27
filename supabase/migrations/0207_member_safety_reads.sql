-- 0207: what a person reads about their own reports and suspensions, and what a moderator reads: the desk and one case. The
-- contract is src/domains/pilot/safety/port.ts (SAFETY_VIEWS). 0201 has the reads of blocks and mutes.
-- Additive: functions only. Requires 0204 and 0206, and replaces nothing.
--
-- Nothing here writes or locks. Each read sees the rows of one moment; only whether a suspension has just run out goes by
-- the clock.
-- One's own: whatever belongs to the actor, so also from before they closed a profile and joined again. It needs an open
-- profile and nothing else: a suspended person still sees why. Desk and case: a joined moderator with a current age answer
-- who is not suspended. A case that a moderator may not judge is left out of the desk, and asked for by name it answers as
-- one that does not exist.
--
-- Refusals (SQLSTATE, message): those of 0201 to 0204, none of its own.
do $$begin
 if to_regprocedure('member_internal.case_facts(text,uuid)') is null or to_regprocedure('member_internal.can_read_media(uuid,uuid)') is null then
  raise exception using errcode='55000',message='MEMBER_SAFETY_READS_REQUIRES_0206';end if;
end $$;

create function member_internal.safety_answer(p_view text,p_body jsonb) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('version',1,'accountId',auth.uid(),'view',p_view,'body',p_body) $$;
create function member_internal.suspension_view(m public.moderation_actions) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('rule',m.rule,'at',member_internal.moment(m.created_at),'until',member_internal.moment(m.until)) $$;
-- A member's name for a moderator, also while it is hidden or consent is withdrawn. Null once that profile is closed.
create function member_internal.case_name(p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('memberId',p.member_id,'handle',p.handle,'displayName',p.display_name) from public.member_profiles p where p.member_id=p_member_id and p.closed_at is null $$;

-- Of the suspensions that run, the one that ends last.
create function public.read_my_standing() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();
begin
 return member_internal.safety_answer('standing',jsonb_build_object(
  'moderator',exists(select 1 from public.moderator_grants g where g.actor_id=mine.actor_id and g.revoked_at is null),
  'suspension',(select member_internal.suspension_view(s) from member_internal.suspensions(mine.actor_id) s order by s.until desc nulls first,s.id desc limit 1)));
end $$;

-- What became of one report: when a decision closed it, and "acted" while the item is hidden or while the hide, warn or
-- suspend that closed it stands. A restore takes back a hide; a lift, in any case, a suspension that still ran.
create function member_internal.report_outcome(r public.content_reports,out outcome text,out decided_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare c public.moderation_actions%rowtype;taken_back boolean;
begin
 select * into c from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.action in ('dismiss','hide','warn','suspend') and m.reports_seen>=r.number
  order by m.number limit 1;
 if not found then outcome:='waiting';return;end if;
 decided_at:=c.created_at;
 taken_back:=case c.action
  when 'hide' then exists(select 1 from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.number>c.number and m.action='restore')
  when 'suspend' then exists(select 1 from public.moderation_actions m where m.author_actor_id=c.author_actor_id and m.id>c.id and m.action='lift' and (c.until is null or m.created_at<c.until))
  else false end;
 outcome:=case when member_internal.is_hidden(r.kind,r.item_id) or (c.action<>'dismiss' and not taken_back) then 'acted' when taken_back then 'reversed' else 'not_acted' end;
end $$;

-- The caller's own reports, 50 at a time, newest first. Neither the item nor its writer is named.
create function public.read_my_reports(p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;page jsonb;
begin
 select * into mark from member_internal.page_after('SAFETY',p_after);
 with listed as (
  select x.*,row_number() over(order by x.created_at desc,x.report_id) n from (select r.report_id,r.created_at,r report from public.content_reports r
   where r.reporter_actor_id=mine.actor_id and r.created_at<=mark.at and (r.created_at<mark.at or r.report_id>mark.id) order by r.created_at desc,r.report_id limit 51) x
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('reportId',l.report_id,'kind',(l.report).kind,'reason',(l.report).reason,'note',(l.report).note,
    'at',member_internal.moment(l.created_at),'outcome',o.outcome,'decidedAt',member_internal.moment(o.decided_at)) order by l.n) filter(where l.n<=50),'[]'),
  'next',case when count(*)>50 then (select member_internal.page_mark(x.created_at,x.report_id) from listed x where x.n=50) end) into page
 from listed l cross join lateral member_internal.report_outcome(l.report) o;
 return member_internal.safety_answer('reports',page);
end $$;

-- What was decided about something the caller wrote, newest first. A dismissed report is never told, nor who decided or
-- the moderator's own note.
create function public.read_my_notices(p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;page jsonb;
begin
 select * into mark from member_internal.page_after('SAFETY',p_after);
 with listed as (
  select x.*,row_number() over(order by x.created_at desc,x.decision_id) n from (select m.* from public.moderation_actions m
   where m.author_actor_id=mine.actor_id and m.action<>'dismiss' and m.created_at<=mark.at and (m.created_at<mark.at or m.decision_id>mark.id)
   order by m.created_at desc,m.decision_id limit 51) x
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('decisionId',l.decision_id,'action',l.action,'kind',l.kind,'madeAt',member_internal.moment(l.item_made_at),
    'rule',l.rule,'until',member_internal.moment(l.until),'at',member_internal.moment(l.created_at)) order by l.n) filter(where l.n<=50),'[]'),
  'next',case when count(*)>50 then (select member_internal.page_mark(x.created_at,x.decision_id) from listed x where x.n=50) end) into page from listed l;
 return member_internal.safety_answer('notices',page);
end $$;

-- One case as the desk lists it. The counts and times are of the open reports, or of all when none is open. The caller has
-- asked review_refusal.
create function member_internal.case_row(p_kind text,p_item uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare c record;counted jsonb;
begin
 select * into c from member_internal.case_facts(p_kind,p_item);
 select jsonb_build_object('reasons',jsonb_agg(jsonb_build_object('reason',x.reason,'count',x.times) order by x.first_number),
   'firstAt',member_internal.moment(min(x.first_at)),'lastAt',member_internal.moment(max(x.last_at))) into counted
  from (select r.reason,count(*) times,min(r.number) first_number,min(r.created_at) first_at,max(r.created_at) last_at from public.content_reports r
   where r.kind=p_kind and r.item_id=p_item and (c.open_reports=0 or r.number>c.reports-c.open_reports) group by r.reason) x;
 return counted||jsonb_build_object('item',jsonb_build_object('kind',p_kind,'id',p_item),'itemState',c.state,'about',member_internal.case_name(c.author_member_id),'openReports',c.open_reports);
end $$;

-- Open cases, the longest waiting first, or decided ones, the latest decision first. A closing action closes the reports
-- numbered 1 to what it saw, so the next number is the one that waits longest. The cases are walked in order until a page is
-- full, so what this moderator may not judge leaves no gap that tells. A case of a kind that is_party doesn't know is left
-- out for everybody, and closes no other. The two tables are read once: a page must not cost more with every case ever made.
create function public.read_case_desk(p_state text,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();refusal text:=member_internal.moderator_refusal(mine.actor_id);
 mark record;c record;rows jsonb:='[]';last_mark text;next_mark text;
begin
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 if coalesce(p_state not in ('open','decided'),true) then raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 select * into mark from member_internal.page_after('SAFETY',p_after);
 for c in with decided as materialized (select m.kind,m.item_id,coalesce(max(m.reports_seen) filter(where m.action in ('dismiss','hide','warn','suspend')),0) seen,
    (array_agg(m.created_at order by m.number desc))[1] at from public.moderation_actions m group by m.kind,m.item_id),
   cases as materialized (select i.kind,i.item_id,case when i.most>coalesce(d.seen,0) then r.created_at else d.at end at
    from (select x.kind,x.item_id,max(x.number) most from public.content_reports x group by x.kind,x.item_id) i left join decided d on d.kind=i.kind and d.item_id=i.item_id
     left join public.content_reports r on r.kind=i.kind and r.item_id=i.item_id and r.number=coalesce(d.seen,0)+1 where (i.most>coalesce(d.seen,0))=(p_state='open'))
   select t.* from cases t where p_after is null or (t.at=mark.at and t.item_id>mark.id) or (t.at<>mark.at and (t.at>mark.at)=(p_state='open'))
   order by case when p_state='open' then t.at end,t.at desc,t.item_id loop
  begin
   refusal:=member_internal.review_refusal(mine.actor_id,c.kind,c.item_id);
  exception when insufficient_privilege then
   if sqlerrm<>'SAFETY_NOT_OPEN' then raise;end if;
   refusal:=sqlerrm;
  end;
  continue when refusal is not null;
  if jsonb_array_length(rows)=50 then next_mark:=last_mark;exit;end if;
  rows:=rows||jsonb_build_array(member_internal.case_row(c.kind,c.item_id));last_mark:=member_internal.page_mark(c.at,c.item_id);
 end loop;
 return member_internal.safety_answer('desk',jsonb_build_object('rows',rows,'next',next_mark));
end $$;

-- One case: what was reported and decided, and what can be done now. It never says who reported. The descriptions of the
-- photos stand at the end of the words. Reports come 50 at a time in the order of their numbers; next is the last number.
create function public.read_case(p_kind text,p_item uuid,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();refusal text;c record;after_number integer:=0;body jsonb;
begin
 if p_item is null or coalesce(p_kind !~ '^[a-z][a-z_]{2,40}$',true) or (p_after is not null and p_after !~ '^[1-9][0-9]{0,8}$') then
  raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 refusal:=member_internal.review_refusal(mine.actor_id,p_kind,p_item);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 if p_after is not null then after_number:=p_after::integer;end if;
 select * into c from member_internal.case_facts(p_kind,p_item);
 body:=member_internal.case_row(p_kind,p_item)||jsonb_build_object('seen',jsonb_build_object('reports',c.reports,'decisions',c.decisions,'suspensions',c.suspensions),
  'actions',to_jsonb(c.actions),'suspensions',(select coalesce(jsonb_agg(member_internal.suspension_view(s) order by s.id),'[]') from member_internal.suspensions(c.author_actor_id) s),
  'copies',(select jsonb_agg(jsonb_build_object('at',member_internal.moment(v.created_at),'text',v.item_text||coalesce(
     (select string_agg(E'\nPhoto '||p.n||': '||(p.x->>'description'),'' order by p.n) from jsonb_array_elements(v.photos) with ordinality p(x,n) where p.x->>'description' is not null),''),
    'photoIds',to_jsonb(v.photo_ids)) order by v.number) from (select l.* from (select distinct on (r.digest) r.* from public.content_reports r
     where r.kind=p_kind and r.item_id=p_item order by r.digest,r.number desc) l order by l.number desc limit 20) v),
  'decisions',(select coalesce(jsonb_agg(jsonb_build_object('decisionId',d.decision_id,'action',d.action,'rule',d.rule,'until',member_internal.moment(d.until),'note',d.note,
     'at',member_internal.moment(d.created_at),'by',member_internal.case_name(d.moderator_member_id)) order by d.number),'[]')
    from (select m.* from public.moderation_actions m where m.kind=p_kind and m.item_id=p_item order by m.number desc limit 200) d),
  'reports',(select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('reportId',r.report_id,'reason',r.reason,'note',r.note,'at',member_internal.moment(r.created_at),
      'open',r.number>c.reports-c.open_reports) order by r.number) filter(where r.number<=after_number+50),'[]'),
     'next',case when count(*)>50 then (after_number+50)::text end)
    from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.number>after_number and r.number<=after_number+51));
 return member_internal.safety_answer('case',body);
end $$;

revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.read_my_standing(),public.read_my_reports(text),public.read_my_notices(text),public.read_case_desk(text,text),public.read_case(text,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.read_my_standing(),public.read_my_reports(text),public.read_my_notices(text),public.read_case_desk(text,text),public.read_case(text,uuid,text) to authenticated;
notify pgrst,'reload schema';
