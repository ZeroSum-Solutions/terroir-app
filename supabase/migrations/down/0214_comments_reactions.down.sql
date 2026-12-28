-- Down 0214: 0213 as it was. It stops while a comment was ever written, also a deleted one, or a report names one.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.content_reports,public.moderation_actions,public.posts,public.comments,public.surface_switches,
 public.write_allowances,member_internal.allowance_uses,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.comments) or exists(select 1 from public.content_reports where kind='comment') then raise exception using errcode='55000',message='COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its trigger on the profiles goes with it.
drop function member_internal.end_comments() cascade;
create or replace function member_internal.post_opens(p_viewer uuid,p_post uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.is_hidden('post',p.post_id) and (coalesce(a.actor_id=p_viewer and (a.closed_at is not null or s.joined),false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
   and (p.audience='everyone' or (v.joined and v.age_confirmed and (p.audience='members'
    or (p.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes')))))))
  from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where p.post_id=p_post),false) $$;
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
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true) else false end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;
create or replace function member_internal.lock_case(p_actor uuid,p_kind text,p_item uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare writer uuid:=(member_internal.case_facts(p_kind,p_item)).author_member_id;
begin
 if writer is not null then perform member_internal.lock_pair(p_actor,writer);end if;
 perform member_internal.lock_item(p_kind,p_item);
end $$;
create or replace function member_internal.review_refusal(p_actor uuid,p_kind text,p_item uuid) returns text
language sql stable security definer set search_path='' as $$
 select coalesce(member_internal.moderator_refusal(p_actor),case when not exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item
    and (r.shared or r.reporter_actor_id<>p_actor or not coalesce(member_internal.blocked_between(p_actor,r.author_actor_id),false)))
   or member_internal.is_party(p_actor,p_kind,p_item) then 'SAFETY_NOT_FOUND' end) $$;
create or replace function member_internal.post_view(p_reader uuid,p public.posts) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('postId',p.post_id,'author',member_internal.person(p.author_member_id),'canChange',x.own,'canDelete',x.own,
  'postVersion',case when x.own then p.version end,'audience',p.audience,'text',p.text,'photos',member_internal.item_photos(p_reader,'post',p.post_id),'wines','[]'::jsonb,
  'postedAt',member_internal.moment(p.posted_at),'changedAt',member_internal.moment(p.changed_at),'likes','{"count":0,"mine":false}'::jsonb,'comments',0)
 from (select a.actor_id=p_reader own from public.member_profiles a where a.member_id=p.author_member_id) x $$;
create or replace function public.read_post(p_post_id uuid) returns jsonb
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
drop function member_internal.lock_people(uuid[]),public.read_comments(uuid,text),public.change_audience(uuid,jsonb),public.delete_comment(uuid,jsonb),public.add_comment(uuid,jsonb),
 member_internal.comments_for(uuid,uuid),member_internal.comment_opens(uuid,public.comments,boolean),member_internal.writer_opens(uuid,uuid,uuid);
drop table public.comments;
delete from public.surface_switches where kind='comment';
delete from public.write_allowances where action='comment';
delete from member_internal.requests where kind in ('add_comment','delete_comment','change_audience');
notify pgrst,'reload schema';
