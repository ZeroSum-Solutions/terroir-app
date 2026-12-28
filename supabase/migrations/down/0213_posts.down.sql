-- Down 0213: 0212 as it was. It stops while a post was ever written, also a deleted one, or a report names one.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.content_reports,public.moderation_actions,public.member_media_uses,public.posts,public.surface_switches,
 public.write_allowances,member_internal.allowance_uses,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.posts) or exists(select 1 from public.content_reports where kind='post') then raise exception using errcode='55000',message='POSTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its trigger on the profiles goes with it.
drop function member_internal.end_posts() cascade;
create or replace function public.report_content(p_operation_key uuid,p_kind text,p_item uuid,p_reason text,p_note text) returns jsonb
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
 perform member_internal.lock_item(p_kind,p_item);
 if p_action in ('suspend','lift') then
  for person in select x from unnest(array[mine.actor_id,(member_internal.case_facts(p_kind,p_item)).author_actor_id]) x where x is not null order by x loop
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||person,202));end loop;
 end if;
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
create or replace function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform member_internal.assert_standing(p_actor);
 if p_kind is not null and not exists(select 1 from public.surface_switches w where w.kind=p_kind and w.is_on) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 perform member_internal.use_allowance(p_actor,p_action);
end $$;
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item
 union all
 select a.member_id,a.actor_id,true,w.merged_into is not null,w.added_at,
  concat_ws(E'\n',w.producer,w.name,'Style: '||w.style,'Country: '||w.country,'Region: '||w.region,'Grapes: '||nullif(array_to_string(w.grapes,', '),'')),'[]'::jsonb
 from public.wine_pages w join public.member_profiles a on a.member_id=w.added_by where p_kind='wine_page' and w.wine_id=p_item $$;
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
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item) else false end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;
drop function public.read_post(uuid),public.read_feed(jsonb),public.delete_post(uuid,jsonb),public.create_post(uuid,jsonb),
 member_internal.post_view(uuid,public.posts),member_internal.post_opens(uuid,uuid,boolean),
 member_internal.report_refusal(uuid,text,uuid),member_internal.lock_case(uuid,text,uuid);
drop table public.posts;
delete from public.surface_switches where kind='post';
delete from public.write_allowances where action='post';
delete from member_internal.requests where kind in ('create_post','delete_post');
notify pgrst,'reload schema';
