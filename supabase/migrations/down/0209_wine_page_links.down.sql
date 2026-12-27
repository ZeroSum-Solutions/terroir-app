-- Down 0209: 0208 as it was. It stops while a wine is linked, or was once, or an answer about a link is kept.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.tenants,public.pilot_releases,public.wine_pages,public.wine_page_links,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.wine_page_links) or exists(select 1 from member_internal.requests where kind='link_wine') or exists(select 1 from member_internal.requests where kind='unlink_wine') then
  raise exception using errcode='55000',message='WINE_PAGE_LINKS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace function member_internal.end_membership(p_actor uuid,p_account_goes boolean) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare gone uuid;
begin
 update public.member_profiles p set closed_at=greatest(clock_timestamp(),p.joined_at),display_name=null,version=p.version+1
  where p.actor_id=p_actor and p.closed_at is null returning p.member_id into gone;
 if p_account_goes then perform member_internal.remove_member_media(p_actor);end if;
 delete from member_internal.requests x where x.actor_id=p_actor and (p_account_goes or x.kind not in ('upload_media','delete_media'));
 return gone is not null;
end $$;
drop function public.read_my_wines(jsonb),public.unlink_own_wine(uuid,jsonb),public.link_own_wine(uuid,jsonb),
 member_internal.wine_link_ok(uuid,jsonb,text),member_internal.lock_own_wine(uuid,uuid,uuid),member_internal.lock_linker(),member_internal.own_wine_scopes(uuid),
 member_internal.linked_releases(uuid,uuid),member_internal.linked_wine(uuid,uuid),member_internal.release_edition(uuid,uuid);
drop table public.wine_page_links;
delete from member_internal.requests where kind in ('link_wine','unlink_wine');
notify pgrst,'reload schema';
