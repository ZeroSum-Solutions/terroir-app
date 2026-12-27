-- Down 0208: 0207 as it was. It stops while a page exists or a report names one.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.content_reports,public.wine_pages,public.wine_page_editions in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.wine_pages) or exists(select 1 from public.content_reports where kind='wine_page') then
  raise exception using errcode='55000',message='WINE_PAGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$ select p_kind='member_profile' $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind is distinct from 'member_profile' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;
drop function public.add_wine_vintage(uuid,jsonb),public.add_wine_page(uuid,jsonb),public.public_wine_page(uuid,uuid),
 member_internal.add_edition(uuid,jsonb),member_internal.assert_year_came(jsonb),member_internal.vintage_ok(jsonb),member_internal.wine_row(public.wine_pages),
 member_internal.wine_facts(public.wine_pages),member_internal.member_origin(),member_internal.name_wine(uuid,uuid),member_internal.wine_vintage(public.wine_page_editions),
 member_internal.wine_edition_ids(uuid),member_internal.wine_ids(uuid),member_internal.wine_now(uuid,uuid);
drop table public.wine_page_editions;
drop table public.wine_pages;
drop function member_internal.wine_text_ok(text,integer),member_internal.wine_key(text);
delete from public.surface_switches where kind='wine_page';
delete from public.write_allowances where action in ('add_wine','add_vintage');
delete from member_internal.requests where kind in ('add_wine','add_vintage');
notify pgrst,'reload schema';
