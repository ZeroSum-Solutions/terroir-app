-- Down 0241: 0240 as it was. 0241 stores no row, so nothing is lost and nothing is refused. The photos of somebody who is suspended now load for
-- others again at once: before this undo, hide the posts that should stay without.
create or replace function member_internal.can_read_media(p_reader uuid,p_media_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare m public.member_media%rowtype;u record;shown boolean;
begin
 select * into m from public.member_media x where x.media_id=p_media_id;
 if m.stored_at is null then return false;end if;
 if m.deleted_at is null then
  if m.owner_actor_id=p_reader then return true;end if;
  shown:=not member_internal.has_withdrawn(m.owner_actor_id);
  for u in select x.kind,x.item_id from public.member_media_uses x where x.media_id=p_media_id order by x.kind,x.item_id loop
   begin
    if shown and member_internal.can_see(p_reader,u.kind,u.item_id) then return true;end if;
    if p_reader is not null and u.kind<>'storage_unit' and member_internal.can_review(p_reader,u.kind,u.item_id) then return true;end if;
   exception when insufficient_privilege then
    if sqlerrm<>'SAFETY_NOT_OPEN' then raise;end if;
   end;
  end loop;
 end if;
 return p_reader is not null and member_internal.can_review_photo(p_reader,p_media_id);
end $$;
create or replace function member_internal.item_photos(p_reader uuid,p_kind text,p_item_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('mediaId',u.media_id,'description',u.description,'width',m.width,'height',m.height) order by u.position,u.media_id),'[]')
 from public.member_media_uses u join public.member_media m on m.media_id=u.media_id
 where u.kind=p_kind and u.item_id=p_item_id and (m.owner_actor_id is not distinct from p_reader or not member_internal.has_withdrawn(m.owner_actor_id)) $$;
create or replace function member_internal.report_outcome(r public.content_reports,out outcome text,out decided_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare c public.moderation_actions%rowtype;taken_back boolean;
begin
 select * into c from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.action in ('dismiss','hide','warn','suspend') and m.reports_seen>=r.number
  order by m.number limit 1;
 if not found then outcome:='waiting';return;end if;
 decided_at:=c.created_at;
 taken_back:=case c.action
  when 'hide' then exists(select 1 from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.number>c.number and m.action='restore')
  when 'suspend' then not exists(select 1 from public.posts t where r.kind='post' and t.post_id=r.item_id and t.page_id is not null)
   and exists(select 1 from public.moderation_actions m where m.author_actor_id=c.author_actor_id and m.id>c.id and m.action='lift' and (c.until is null or m.created_at<c.until))
  else false end;
 outcome:=case when member_internal.is_hidden(r.kind,r.item_id) or (c.action<>'dismiss' and not taken_back) then 'acted' when taken_back then 'reversed' else 'not_acted' end;
end $$;
drop function member_internal.photo_rests(uuid,text,uuid),member_internal.is_unsigned(text,uuid);
notify pgrst,'reload schema';
