-- Down 0234: 0233 as it was. A wine's story loses its reviews and posts, and nothing else: 0234 stores no row, so nothing is refused.
-- Only the first lock waits. If the other table is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.wine_reviews in access exclusive mode;
lock table public.post_items in access exclusive mode nowait;
create or replace function member_internal.watch_view(p_actor uuid,p_wine_id uuid,p_since timestamptz,p_seen_until timestamptz) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('since',member_internal.moment(p_since),'seenUntil',member_internal.moment(p_seen_until),
  'readTo',greatest(member_internal.moment(p_seen_until) collate "C",max(e.arrived collate "C")),'newCount',least(count(*) filter(where e.is_new),100))
 from member_internal.story_entries(p_actor,p_wine_id,p_seen_until) e $$;
create or replace function member_internal.story_view(p_reader public.member_profiles,p_wine_id uuid,p_edition_id uuid,p_only text,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=20;mark text[];now_at record;held record;answer jsonb;
begin
 if p_wine_id is null or p_only<>'new' then raise exception using errcode='22023',message='STORY_REQUEST_INVALID';end if;
 if p_after is not null then
  mark:=regexp_match(p_after,'^([0-9TZ:.-]{0,27}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z) ([a-z_]{1,20}) ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$');
  if mark is null then raise exception using errcode='22023',message='STORY_REQUEST_INVALID';end if;
 end if;
 select n.wine_id,n.edition_id into now_at from member_internal.wine_now(p_wine_id,p_edition_id) n;
 if not found then raise exception using errcode='42501',message='STORY_NOT_FOUND';end if;
 select min(w.since) since,min(w.seen_until) seen_until into held from public.wine_watches w
  where w.member_id=p_reader.member_id and w.wine_id=any(member_internal.wine_ids(now_at.wine_id));
 with found as (select e.*,row_number() over(order by e.said collate "C" desc,e.arrived collate "C" desc,e.kind collate "C" desc,e.id collate "C" desc) n
   from member_internal.story_entries(p_reader.actor_id,now_at.wine_id,held.seen_until) e
   where (now_at.edition_id is null or e.vintages @> jsonb_build_array(jsonb_build_object('editionId',now_at.edition_id))) and (p_only is null or e.is_new)
    and (mark is null or (e.said collate "C",e.arrived collate "C",e.kind collate "C",e.id collate "C")<(mark[1],mark[2],mark[3],mark[4])))
 select jsonb_build_object('wineId',now_at.wine_id,'editionId',now_at.edition_id,
  'watch',case when held.since is not null then member_internal.watch_view(p_reader.actor_id,now_at.wine_id,held.since,held.seen_until) end,
  'rows',coalesce(jsonb_agg(f.shows||jsonb_build_object('kind',f.kind,'id',f.id,'date',f.said,'arrivedAt',f.arrived,'isNew',f.is_new,'vintages',f.vintages,'own',null)
    order by f.n) filter(where f.n<=most),'[]'),
  'next',case when count(*)>most then max(concat_ws(' ',f.said,f.arrived,f.kind,f.id)) filter(where f.n=most) end) into answer from found f;
 return member_internal.safety_answer('story',answer);
end $$;
drop function member_internal.story_written(uuid,uuid,uuid,text,timestamptz,text[],integer);
drop function member_internal.story_shows(uuid,uuid,text,uuid);
drop index public.wine_reviews_story_idx;
drop index public.post_items_story_idx;
notify pgrst,'reload schema';
