-- 0206: who may look at a photo, one's own photos, and removing the files of deleted ones. The contract is
-- src/domains/pilot/media/port.ts. The reads of the Safety lane come with 0207.
-- Additive: functions only. Requires 0205, and replaces five functions of 0205 and one of 0204 (see "Repairs").
--
-- A photo has no audience of its own. can_read_media says yes to four readers and to nobody else:
--   its owner                    while it is stored and not deleted
--   whoever sees an item with it can_see says yes now, and the owner's consent is not withdrawn
--   a moderator of such an item  can_review says yes: it was reported, and it is not their own case
--   a moderator of the evidence  can_review_photo says yes, also after the photo was deleted or taken off
-- Each is asked again on every read, so nobody keeps a photo because they saw it before. A suspension closes the two
-- moderator lines; a suspended person still reads what others read.
--
-- Files. SQL can't remove one. claim_media_removals hands out deleted photos, the server asks the bucket, and
-- confirm_media_removed drops the rows whose file is gone. A caller that stops halfway leaves a row that is handed out again.
--
-- Refusals (SQLSTATE, message): those of 0205 and, from read_media, 42501 PEOPLE_NOT_JOINED and PEOPLE_AGE_NEEDED.
do $$begin
 if to_regprocedure('member_internal.attach_media(uuid,text,uuid,jsonb)') is null then
  raise exception using errcode='55000',message='MEMBER_READS_REQUIRES_0205';end if;
 -- photo_text_ok gets stricter under the check of this table. No item can use a photo yet, so there is no row to break.
 if exists(select 1 from public.member_media_uses) then
  raise exception using errcode='55000',message='MEMBER_READS_REQUIRES_NO_USED_PHOTOS';end if;
end $$;

-- p_reader is an actor, or null for a visitor whose age the server checked. A kind that can_see or can_review doesn't know
-- is a no, not an error: the error would tell a stranger that the photo exists, and close it to somebody who sees it on
-- another item. Nobody can report a storage map, so can_review isn't asked about one.
create function member_internal.can_read_media(p_reader uuid,p_media_id uuid) returns boolean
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

-- Yes or no for the signed-in person; after a yes the server sends the bytes. Their own photo comes first, also without a
-- profile. The rest is asked for any id, so the refusals tell nothing about it. The reader is never null here.
create function public.read_media(p_media_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare a uuid:=member_internal.own_actor();mine public.member_profiles%rowtype;
begin
 if p_media_id is null then raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 if exists(select 1 from public.member_media m where m.media_id=p_media_id and m.owner_actor_id=a and m.stored_at is not null and m.deleted_at is null) then return true;end if;
 mine:=member_internal.reader_profile();
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.can_read_media(mine.actor_id,p_media_id);
end $$;

-- For the app server only, after it checked the visitor's age. Never for a member whose account is on.
create function public.public_read_media(p_media_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_media_id is null then raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 return member_internal.can_read_media(null,p_media_id);
end $$;

-- The person's own photos, 100 at a time in order of id, for a copy of their data. It needs no profile. An account that
-- never had an actor gets an empty page.
create function public.read_my_media(p_after uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a uuid:=member_internal.own_actor();page jsonb;
begin
 with listed as (
  select x.*,row_number() over(order by x.media_id) n from (select m.* from public.member_media m
   where m.owner_actor_id=a and m.stored_at is not null and m.deleted_at is null and (p_after is null or m.media_id>p_after) order by m.media_id limit 101) x
 )
 select jsonb_build_object('photos',coalesce(jsonb_agg(jsonb_build_object('mediaId',l.media_id,'width',l.width,'height',l.height,'storedBytes',l.stored_bytes,
    'rights',l.rights,'rightsVersion',l.rights_version,'uploadedAt',member_internal.moment(l.stored_at),
    'uses',(select coalesce(jsonb_agg(jsonb_build_object('kind',u.kind,'itemId',u.item_id) order by u.kind,u.item_id),'[]') from public.member_media_uses u where u.media_id=l.media_id))
   order by l.n) filter(where l.n<=100),'[]'),
  'next',case when count(*)>100 then (select x.media_id from listed x where x.n=100) end) into page from listed l;
 return jsonb_build_object('version',1,'view','mine','accountId',auth.uid())||page;
end $$;

-- First it deletes what no item used within a day, the oldest first and at most p_limit. Then it hands out photos deleted at least an hour ago, by when no upload
-- or report that was running still is: first those it never handed out, then those longest ago, until each is confirmed. What
-- an open report names stays. It waits for nobody: it skips a photo that somebody holds, and while another call runs it hands
-- out nothing. That turn is taken in a statement of its own, so the next one sees what the call before it handed out.
create function public.claim_media_removals(p_limit integer) returns uuid[]
language plpgsql volatile security definer set search_path='' as $$
declare now_at timestamptz:=clock_timestamp();claimed uuid[];
begin
 if coalesce(p_limit not between 1 and 100,true) then raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('media_removals',206)) then return '{}';end if;
 perform member_internal.drop_media(array(select m.media_id from public.member_media m
  where m.used_at is null and m.deleted_at is null and m.started_at<=now_at-interval '24 hours' order by m.started_at,m.media_id limit p_limit for update skip locked));
 claimed:=array(select m.media_id from public.member_media m where m.deleted_at<=now_at-interval '1 hour' and not member_internal.is_evidence(m.media_id)
  order by m.claimed_at nulls first,m.deleted_at limit p_limit for update skip locked);
 update public.member_media m set claimed_at=now_at where m.media_id=any(claimed);
 return claimed;
end $$;

-- After the server asked the bucket. It answers the ids whose rows it dropped: handed out before, file gone, still deleted,
-- and no evidence. Every other row stays, to be handed out again. The key of the upload stays too: it answers
-- MEDIA_NOT_FOUND.
create function public.confirm_media_removed(p_media_ids uuid[]) returns uuid[]
language plpgsql volatile security definer set search_path='' as $$
declare dropped uuid[];
begin
 if p_media_ids is null or cardinality(p_media_ids)>100 or exists(select 1 from unnest(p_media_ids) x where x is null) then
  raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 perform 1 from public.member_media m where m.media_id=any(p_media_ids) order by m.media_id for update;
 with gone as (delete from public.member_media m where m.media_id=any(p_media_ids) and m.deleted_at is not null and m.claimed_at is not null
   and not member_internal.is_evidence(m.media_id)
   and not exists(select 1 from storage.objects o where o.bucket_id='member-media' and o.name=m.media_id||'.webp') returning m.media_id)
  select coalesce(array_agg(g.media_id order by g.media_id),'{}') into dropped from gone g;
 return dropped;
end $$;

-- Repairs.
-- 1. The key goes only with the photo it names: the same key may have started a newer upload since.
create or replace function member_internal.drop_media(p_media_ids uuid[]) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 delete from public.member_media_uses u where u.media_id=any(p_media_ids);
 delete from member_internal.requests r using public.member_media m where m.media_id=any(p_media_ids) and m.stored_at is null
  and r.actor_id=m.owner_actor_id and r.request_key=m.operation_key and r.kind='upload_media'
  and r.result->>'mediaId'=m.media_id::text;
 update public.member_media m set deleted_at=clock_timestamp() where m.media_id=any(p_media_ids) and m.deleted_at is null;
end $$;

-- 2. CASE, because AND doesn't promise that the shape is looked at before the cast.
create or replace function member_internal.count_ok(p jsonb,p_most integer) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='number' and p::text ~ '^[1-9][0-9]{0,8}$' then p::text::integer<=p_most end,false) $$;

-- 3. Where a person must stand to write anything: the part of 0204's assert_can_act that asks for no kind and spends no
-- allowance.
create function member_internal.assert_standing(p_actor uuid) returns void
language plpgsql stable security definer set search_path='' as $$
declare s record;
begin
 select * into s from member_internal.actor_standing(p_actor);
 if not s.joined then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 if not s.age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not s.consent_given then raise exception using errcode='42501',message='PEOPLE_CONSENT_NEEDED';end if;
 if member_internal.is_suspended(p_actor) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
end $$;
create or replace function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform member_internal.assert_standing(p_actor);
 if p_kind is not null and not exists(select 1 from public.surface_switches w where w.kind=p_kind and w.is_on) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 perform member_internal.use_allowance(p_actor,p_action);
end $$;
-- A known key spends nothing. But "send the file" is a yes to a write, so an unfinished upload asks the standing again; the
-- receipt of a stored one doesn't. Asking again keeps a photo for another day only during the day after the key was first
-- used, so an unused photo lives two days at most. Once its time is over, an unfinished one is a new upload, and a stored
-- one that nothing uses is gone, whether or not claim_media_removals has been there yet. For an unfinished one it is over an
-- hour early: whoever is told to send the file has the time to send it and to use the photo.
create or replace function public.start_media_upload(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;prior jsonb;m public.member_media%rowtype;recent boolean;over boolean;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command-array['kind','sourceSha256','sourceBytes','rights','rightsVersion']<>'{}'
 or p_command->>'kind' is distinct from 'upload' or coalesce((p_command->'sourceSha256')::text !~ '^"[0-9a-f]{64}"$',true) or not member_internal.count_ok(p_command->'sourceBytes',10000000)
 or coalesce(p_command->>'rights' not in ('took_it','has_permission'),true) or coalesce((p_command->'rightsVersion')::text !~ '^"[a-z0-9-]{1,40}"$',true) then
  raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 perform member_internal.lock_account();
 perform 1 from public.actors x where x.auth_user_id=auth.uid() for share;
 a:=member_internal.own_actor();
 if a is not null then
  perform setup_internal.caller_actor(false);
  prior:=member_internal.replay('MEDIA',a,'upload_media',p_operation_key,p_command);
 end if;
 if prior is not null then
  select * into m from public.member_media x where x.media_id=(prior->>'mediaId')::uuid for update;
  if m.media_id is null or (m.stored_at is not null and m.deleted_at is not null) then raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
  if m.deleted_at is null then
   recent:=exists(select 1 from member_internal.requests r where r.actor_id=a and r.request_key=p_operation_key and r.created_at>clock_timestamp()-interval '24 hours');
   over:=not recent and m.used_at is null and m.started_at<=clock_timestamp()-case when m.stored_at is null then interval '23 hours' else interval '24 hours' end;
   if over and m.stored_at is not null then raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
   if m.stored_at is null then perform member_internal.assert_standing(a);end if;
   if recent then update public.member_media x set started_at=clock_timestamp() where x.media_id=m.media_id;end if;
   if m.stored_at is not null then return jsonb_build_object('state','stored','receipt',member_internal.upload_receipt(m,true));end if;
   if not over then return jsonb_build_object('state','started','mediaId',m.media_id);end if;
   perform member_internal.drop_media(array[m.media_id]);
  end if;
  -- It was deleted, with its key, just now or while this call waited for it: start again, as a new upload.
 end if;
 perform member_internal.assert_can_act(a,'upload',null);
 insert into public.member_media(owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version)
  values(a,p_operation_key,p_command->>'sourceSha256',(p_command->>'sourceBytes')::integer,p_command->>'rights',p_command->>'rightsVersion') returning * into m;
 perform member_internal.remember(a,'upload_media',p_operation_key,p_command,jsonb_build_object('mediaId',m.media_id));
 return jsonb_build_object('state','started','mediaId',m.media_id);
end $$;

-- 4. A null actor or a kind without a table is refused before anything is read. The rest is 0205's.
create or replace function member_internal.attach_media(p_actor uuid,p_kind text,p_item_id uuid,p_photos jsonb) returns void
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';wanted uuid[];shown uuid[];unseen uuid[];
begin
 if p_actor is null or coalesce(p_kind not in ('storage_unit','post','message','producer_page','club'),true) or p_item_id is null or jsonb_typeof(p_photos) is distinct from 'object' or p_photos-array['photos','shown']<>'{}'
 or jsonb_typeof(p_photos->'photos') is distinct from 'array' or jsonb_typeof(p_photos->'shown') is distinct from 'array' then
  raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 if jsonb_array_length(p_photos->'photos')>10 then raise exception using errcode='PT409',message='MEDIA_ITEM_FULL';end if;
 if exists(select 1 from jsonb_array_elements(p_photos->'photos') x where jsonb_typeof(x)<>'object' or not x ?& array['mediaId','description'] or x-array['mediaId','description']<>'{}'
   or coalesce(x->>'mediaId' !~ uuid_shape,true) or jsonb_typeof(x->'description') not in ('null','string')
   or (x->>'description' is not null and not member_internal.photo_text_ok(x->>'description')))
 or exists(select 1 from jsonb_array_elements_text(p_photos->'shown') x where coalesce(x !~ uuid_shape,true)) or jsonb_array_length(p_photos->'shown')>10
 or (select count(distinct x->>'mediaId')<count(*) from jsonb_array_elements(p_photos->'photos') x) then raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 wanted:=array(select (x->>'mediaId')::uuid from jsonb_array_elements(p_photos->'photos') with ordinality l(x,n) order by n);
 shown:=array(select x::uuid from jsonb_array_elements_text(p_photos->'shown') x);
 -- Somebody else's photo that isn't on the item is not waited for: the wait would tell that it exists.
 perform 1 from public.member_media m where m.media_id in (select w.media_id from public.member_media w where w.media_id=any(wanted) and w.owner_actor_id=p_actor
  union select u.media_id from public.member_media_uses u where u.kind=p_kind and u.item_id=p_item_id) order by m.media_id for update;
 -- What stays unseen: each with how many of the ones p_actor can't see come from it on, so the last of those go first.
 unseen:=array(select x.media_id from (select u.media_id,u.position,h.hidden,count(*) filter(where h.hidden) over(order by u.position desc,u.media_id desc) from_here,count(*) over() most
   from public.member_media_uses u join public.member_media m on m.media_id=u.media_id
    cross join lateral (select m.owner_actor_id is distinct from p_actor and member_internal.has_withdrawn(m.owner_actor_id) hidden) h
   where u.kind=p_kind and u.item_id=p_item_id and not u.media_id=any(wanted||shown)) x
  where not (x.hidden and x.from_here<=cardinality(wanted)+x.most-10) order by x.position,x.media_id);
 if exists(select 1 from unnest(wanted) w where not exists(select 1 from public.member_media_uses u where u.kind=p_kind and u.item_id=p_item_id and u.media_id=w)
  and not exists(select 1 from public.member_media m where m.media_id=w and m.owner_actor_id=p_actor and m.stored_at is not null and m.deleted_at is null)) then
  raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
 if cardinality(wanted)+cardinality(unseen)>10 then raise exception using errcode='PT409',message='MEDIA_ITEM_FULL';end if;
 insert into public.member_media_uses as u(kind,item_id,media_id,position,description)
  select p_kind,p_item_id,(x->>'mediaId')::uuid,n,x->>'description' from jsonb_array_elements(p_photos->'photos') with ordinality l(x,n)
  on conflict (kind,item_id,media_id) do update set position=excluded.position,description=excluded.description;
 update public.member_media_uses u set position=cardinality(wanted)+k.n from unnest(unseen) with ordinality k(id,n) where u.kind=p_kind and u.item_id=p_item_id and u.media_id=k.id;
 update public.member_media m set used_at=clock_timestamp() where m.media_id=any(wanted) and m.used_at is null;
 perform member_internal.take_off(p_kind,p_item_id,wanted||unseen);
end $$;

-- What a photo shows. Both sides allow 300 characters and count them the same way, but the port trims every kind of white
-- space before it counts, and btrim only the plain space. So a description of nothing but no-break spaces passed here.
create or replace function member_internal.photo_text_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(char_length(p) between 1 and 300 and p !~ '^[ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]|[ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$'
  and (select not bool_or(ascii(c)<32 or ascii(c) between 127 and 159) from unnest(string_to_array(p,null)) c),false) $$;

revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.read_media(uuid),public.public_read_media(uuid),public.read_my_media(uuid),public.claim_media_removals(integer),
 public.confirm_media_removed(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.read_media(uuid),public.read_my_media(uuid) to authenticated;
grant execute on function public.public_read_media(uuid),public.claim_media_removals(integer),public.confirm_media_removed(uuid[]) to service_role;
notify pgrst,'reload schema';
