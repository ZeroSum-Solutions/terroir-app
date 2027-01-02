-- 0241: while somebody is suspended, the photos on their own posts don't load for others. It is Safety's rule for what
-- src/domains/pilot/media/port.ts shows. Two functions, and three that ask them: two of 0205 and 0206, and report_outcome of 0232. No table and no row.
-- Additive. Requires 0240.
--
-- WHAT RESTS. A photo on a post under the person's own name, until the suspension ends or is lifted. Nothing is deleted, so it is back at that moment.
-- Its id and its description rest with it, in the feed, in the story of a wine and wherever else the post is shown.
-- WHAT STAYS, on purpose. Words: a suspension stops what a person does, and a moderator hides an item that has to go. Photos in a chat, on a storage
-- map, on a club and on a producer's page or its posts: a moderator hides those one by one. No page says who put a photo on a club, and one that goes
-- at the moment of a suspension or a block would. So a block takes none off either.
-- NO NAME. Readers never learn who wrote a page's post or added a price. Whoever reported one reads `acted` and when. So a suspension that was decided
-- on such an item lets every photo stay: one that goes at that moment would be the name. And its lift turns no report: 0232 said so for a page's post,
-- and here it holds for a price too.
-- WHO STILL SEES IT. Its owner, a moderator of a post that was reported, and the copy in a report, as 0206 and 0205 have it.
-- Comments, reviews, listings and profiles have no photos. A migration that gives them some adds its kind to photo_rests, and one whose readers don't
-- see who wrote an item adds that to is_unsigned.
do $$begin
 if to_regprocedure('public.read_my_bottle_records(text)') is null then
  raise exception using errcode='55000',message='SUSPENDED_PHOTOS_REQUIRES_0240';end if;
end $$;

-- Whether readers see this item without the name of whoever wrote it, and a moderator can still suspend that person over it.
create function member_internal.is_unsigned(p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 return p_kind='wine_price' or (p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and t.page_id is not null));
end $$;
-- Whether a photo of this person on this item is for its owner alone now.
create function member_internal.photo_rests(p_owner uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 return member_internal.has_withdrawn(p_owner) or (p_kind='post'
  and exists(select 1 from member_internal.suspensions(p_owner) s where not member_internal.is_unsigned(s.kind,s.item_id)) and not member_internal.is_unsigned(p_kind,p_item));
end $$;

-- 0206's. It asks for each item, because one photo can be on a post and in a chat.
create or replace function member_internal.can_read_media(p_reader uuid,p_media_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare m public.member_media%rowtype;u record;
begin
 select * into m from public.member_media x where x.media_id=p_media_id;
 if m.stored_at is null then return false;end if;
 if m.deleted_at is null then
  if m.owner_actor_id=p_reader then return true;end if;
  for u in select x.kind,x.item_id from public.member_media_uses x where x.media_id=p_media_id order by x.kind,x.item_id loop
   begin
    if not member_internal.photo_rests(m.owner_actor_id,u.kind,u.item_id) and member_internal.can_see(p_reader,u.kind,u.item_id) then return true;end if;
    if p_reader is not null and u.kind<>'storage_unit' and member_internal.can_review(p_reader,u.kind,u.item_id) then return true;end if;
   exception when insufficient_privilege then
    if sqlerrm<>'SAFETY_NOT_OPEN' then raise;end if;
   end;
  end loop;
 end if;
 return p_reader is not null and member_internal.can_review_photo(p_reader,p_media_id);
end $$;

-- 0205's. attach_media goes by the consent alone: only a person's own photos are on their post, and none of the others rest.
create or replace function member_internal.item_photos(p_reader uuid,p_kind text,p_item_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('mediaId',u.media_id,'description',u.description,'width',m.width,'height',m.height) order by u.position,u.media_id),'[]')
 from public.member_media_uses u join public.member_media m on m.media_id=u.media_id
 where u.kind=p_kind and u.item_id=p_item_id and (m.owner_actor_id is not distinct from p_reader or not member_internal.photo_rests(m.owner_actor_id,p_kind,p_item_id)) $$;

-- 0232's. A lift takes nothing back for what has no name on it: two things that turn at one moment would name its writer.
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
  when 'suspend' then not member_internal.is_unsigned(r.kind,r.item_id)
   and exists(select 1 from public.moderation_actions m where m.author_actor_id=c.author_actor_id and m.id>c.id and m.action='lift' and (c.until is null or m.created_at<c.until))
  else false end;
 outcome:=case when member_internal.is_hidden(r.kind,r.item_id) or (c.action<>'dismiss' and not taken_back) then 'acted' when taken_back then 'reversed' else 'not_acted' end;
end $$;

revoke all on function member_internal.is_unsigned(text,uuid),member_internal.photo_rests(uuid,text,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
