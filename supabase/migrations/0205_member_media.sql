-- 0205: photos. A person uploads a photo, an item uses it, and it goes when nothing uses it or its owner deletes it. The
-- contract is src/domains/pilot/media/port.ts. Who may look at a photo, and removing the files, come with 0206.
-- Additive. Requires 0204, and replaces one helper of 0200: end_membership (an account that goes takes its photos along).
--
-- A photo belongs to an actor, not to a profile. It is started, then stored once its bytes are in the bucket, then deleted.
-- One that loses its last use is deleted at once, so a photo is in use, new, or deleted. SQL can't remove a file, so the
-- row of a deleted photo stays until 0206 has seen that the file is gone.
--
-- Locks, in this order: the account, the item, then the photos in order of id. Every function here that changes a photo or
-- its uses holds the photo before it decides: it reads the state with the lock or after it, and the uses in a later
-- statement. So no photo is used and deleted at once.
--
-- Refusals (SQLSTATE, message), besides those of assert_can_act:
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED
--   22023 MEDIA_REQUEST_INVALID     23505 MEDIA_KEY_CONFLICT
--   42501 MEDIA_NOT_FOUND           one answer for missing, deleted, unfinished and somebody else's
--   PT409 MEDIA_ITEM_FULL           more than 10 photos on one item
do $$begin
 if to_regprocedure('member_internal.can_review_photo(uuid,uuid)') is null or to_regclass('storage.buckets') is null then
  raise exception using errcode='55000',message='MEMBER_MEDIA_REQUIRES_0204';end if;
end $$;

-- Private, and with no storage policy: only the server's own client moves bytes, so nobody can store a file that skipped
-- the rewrite which drops location and camera data. The object of a photo is <media id>.webp.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('member-media','member-media',false,10000000,array['image/webp']);
insert into public.write_allowances(action,hourly) values('upload',60);

-- What a photo shows, for someone who can't see it.
create function member_internal.photo_text_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(char_length(p) between 1 and 300 and p=btrim(p)
  and (select not bool_or(ascii(c)<32 or ascii(c) between 127 and 159) from unnest(string_to_array(p,null)) c),false) $$;

-- source_*: the file the person chose. sha256 and what follows it: the file the server wrote. used_at: when an item first
-- used it; a photo without it is deleted a day after started_at. claimed_at: when its file was last handed out for removal.
create table public.member_media (
 media_id uuid primary key default gen_random_uuid(),
 owner_actor_id uuid not null references public.actors(id) on delete restrict,
 operation_key uuid not null,
 source_sha256 text not null check(source_sha256 ~ '^[0-9a-f]{64}$'),
 source_bytes integer not null check(source_bytes between 1 and 10000000),
 rights text not null check(rights in ('took_it','has_permission')),
 rights_version text not null check(rights_version ~ '^[a-z0-9-]{1,40}$'),
 started_at timestamptz not null default clock_timestamp(),
 stored_at timestamptz,
 sha256 text check(sha256 ~ '^[0-9a-f]{64}$'),
 stored_bytes integer check(stored_bytes between 1 and 10000000),
 width integer check(width between 1 and 4096),
 height integer check(height between 1 and 4096),
 used_at timestamptz,
 deleted_at timestamptz,
 claimed_at timestamptz,
 check(num_nulls(stored_at,sha256,stored_bytes,width,height) in (0,5)),
 check(used_at is null or stored_at is not null),
 check(claimed_at is null or deleted_at is not null)
);
create index member_media_owner_idx on public.member_media(owner_actor_id,media_id);
create index member_media_unused_idx on public.member_media(started_at) where used_at is null and deleted_at is null;
create index member_media_deleted_idx on public.member_media(claimed_at nulls first,deleted_at) where deleted_at is not null;

-- Where a photo is used. The kinds are the port's; a new one needs a migration.
create table public.member_media_uses (
 kind text not null check(kind in ('storage_unit','post','message','producer_page','club')),
 item_id uuid not null,
 media_id uuid not null references public.member_media(media_id) on delete restrict,
 position integer not null check(position between 1 and 10),
 description text check(description is null or member_internal.photo_text_ok(description)),
 primary key(kind,item_id,media_id)
);
create index member_media_uses_media_idx on public.member_media_uses(media_id);

-- The actor of the signed-in account, or null when it never had one. It asks for no profile: a person who closed theirs may
-- still delete their photos and take a copy.
create function member_internal.own_actor() returns uuid
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=setup_internal.require_session();a public.actors%rowtype;
begin
 select * into a from public.actors x where x.auth_user_id=uid;
 if a.disabled_at is not null then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;
 return a.id;
end $$;

-- Whether a person's latest consent, under any profile they ever had, is a no. Closing the profile doesn't undo it; only a
-- new yes does. Their photos are then hidden from everyone else, wherever they are used. The newest answer of each profile
-- first, through its index: without table statistics the planner would walk through everybody's.
create function member_internal.has_withdrawn(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not c.agreed from public.member_profiles p cross join lateral (select x.id,x.agreed from public.member_consents x
  where x.member_id=p.member_id and x.purpose='membership' order by x.id desc limit 1) c where p.actor_id=p_actor order by c.id desc limit 1),false) $$;

-- Deletes photos and takes them off every item. The caller holds their locks. The key of an upload that never finished goes
-- too, so the same request can start again. The key of a finished one stays: it answers MEDIA_NOT_FOUND from then on.
create function member_internal.drop_media(p_media_ids uuid[]) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 delete from public.member_media_uses u where u.media_id=any(p_media_ids);
 delete from member_internal.requests r using public.member_media m where m.media_id=any(p_media_ids) and m.stored_at is null
  and r.actor_id=m.owner_actor_id and r.request_key=m.operation_key and r.kind='upload_media';
 update public.member_media m set deleted_at=clock_timestamp() where m.media_id=any(p_media_ids) and m.deleted_at is null;
end $$;

create function member_internal.upload_receipt(m public.member_media,p_replayed boolean) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('version',1,'operationKey',m.operation_key,'replayed',p_replayed,'command',jsonb_build_object('kind','upload',
  'sourceSha256',m.source_sha256,'sourceBytes',m.source_bytes,'rights',m.rights,'rightsVersion',m.rights_version),
  'photo',jsonb_build_object('mediaId',m.media_id,'width',m.width,'height',m.height)) $$;

-- A whole number from 1 to p_most in a JSON object.
create function member_internal.count_ok(p jsonb,p_most integer) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p)='number' and p::text ~ '^[1-9][0-9]{0,8}$' and p::text::integer<=p_most,false) $$;

-- "Send the file", or the first receipt when this key already stored it. A known key is answered before anything is asked.
create function public.start_media_upload(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;prior jsonb;m public.member_media%rowtype;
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
   update public.member_media x set started_at=clock_timestamp() where x.media_id=m.media_id;
   return case when m.stored_at is null then jsonb_build_object('state','started','mediaId',m.media_id)
    else jsonb_build_object('state','stored','receipt',member_internal.upload_receipt(m,true)) end;
  end if;
  -- It was deleted, with its key, while this call waited for it: start again.
 end if;
 perform member_internal.assert_can_act(a,'upload',null);
 insert into public.member_media(owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version)
  values(a,p_operation_key,p_command->>'sourceSha256',(p_command->>'sourceBytes')::integer,p_command->>'rights',p_command->>'rightsVersion') returning * into m;
 perform member_internal.remember(a,'upload_media',p_operation_key,p_command,jsonb_build_object('mediaId',m.media_id));
 return jsonb_build_object('state','started','mediaId',m.media_id);
end $$;

-- For the app server, once it has put the file in the bucket. Null when the bucket doesn't hold it: the outcome is unknown.
create function public.finish_media_upload(p_media_id uuid,p_stored jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare m public.member_media%rowtype;
begin
 if p_media_id is null or jsonb_typeof(p_stored) is distinct from 'object' or p_stored-array['sha256','storedBytes','width','height']<>'{}'
 or coalesce((p_stored->'sha256')::text !~ '^"[0-9a-f]{64}"$',true) or not member_internal.count_ok(p_stored->'storedBytes',10000000)
 or not member_internal.count_ok(p_stored->'width',4096) or not member_internal.count_ok(p_stored->'height',4096) then
  raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 select * into m from public.member_media x where x.media_id=p_media_id for update;
 if m.media_id is null or m.deleted_at is not null then raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
 if m.stored_at is not null then return member_internal.upload_receipt(m,true);end if;
 if not exists(select 1 from storage.objects o where o.bucket_id='member-media' and o.name=p_media_id||'.webp'
  and o.metadata->>'mimetype'='image/webp' and o.metadata->>'size'=p_stored->>'storedBytes') then return null;end if;
 update public.member_media x set stored_at=clock_timestamp(),sha256=p_stored->>'sha256',stored_bytes=(p_stored->>'storedBytes')::integer,
  width=(p_stored->>'width')::integer,height=(p_stored->>'height')::integer where x.media_id=p_media_id returning * into m;
 return member_internal.upload_receipt(m,false);
end $$;

-- The owner only. Never refused for age, consent, a suspension, an allowance or a closed profile.
create function public.delete_media(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;prior jsonb;m public.member_media%rowtype;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command-array['kind','mediaId']<>'{}' or p_command->>'kind' is distinct from 'delete'
 or coalesce(p_command->>'mediaId' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',true) then raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 perform member_internal.lock_account();
 perform 1 from public.actors x where x.auth_user_id=auth.uid() for share;
 a:=member_internal.own_actor();
 if a is null then raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
 perform setup_internal.caller_actor(false);
 prior:=member_internal.replay('MEDIA',a,'delete_media',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 select * into m from public.member_media x where x.media_id=(p_command->>'mediaId')::uuid and x.owner_actor_id=a for update;
 if m.stored_at is null or m.deleted_at is not null then raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
 perform member_internal.drop_media(array[m.media_id]);
 return member_internal.remember(a,'delete_media',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'command',p_command,
  'deletedAt',(select member_internal.moment(x.deleted_at) from public.member_media x where x.media_id=m.media_id)));
end $$;

-- The photos of an item, for its own function, which has locked the item and checked that p_actor may change it. p_photos is
-- {photos: [{mediaId, description}], shown: [ids]}: the whole new list, and what p_actor was shown when they opened the item.
-- A photo that is new to the item is p_actor's own; one that is there already may stay, move or go. One in neither list was
-- not seen: its owner withdrew consent, or somebody else just added it. It stays, after the listed ones. When there is no room
-- for 10, the last of those that item_photos still keeps from p_actor go; if that is not enough, nothing changes.
create function member_internal.attach_media(p_actor uuid,p_kind text,p_item_id uuid,p_photos jsonb) returns void
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';wanted uuid[];shown uuid[];unseen uuid[];
begin
 if p_kind is null or p_item_id is null or jsonb_typeof(p_photos) is distinct from 'object' or p_photos-array['photos','shown']<>'{}'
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

-- Takes all photos off an item but those in p_keep, and deletes the ones that lose their last use. The caller holds their locks.
create function member_internal.take_off(p_kind text,p_item_id uuid,p_keep uuid[]) returns void
language plpgsql volatile security definer set search_path='' as $$
declare gone uuid[];
begin
 with x as (delete from public.member_media_uses u where u.kind=p_kind and u.item_id=p_item_id and not u.media_id=any(p_keep) returning u.media_id)
  select coalesce(array_agg(x.media_id),'{}') into gone from x;
 perform member_internal.drop_media(array(select g from unnest(gone) g where not exists(select 1 from public.member_media_uses u where u.media_id=g)));
end $$;

-- For an item that is being deleted: every photo comes off, those that some people don't see too.
create function member_internal.detach_media(p_kind text,p_item_id uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform 1 from public.member_media m where m.media_id in (select u.media_id from public.member_media_uses u where u.kind=p_kind and u.item_id=p_item_id)
  order by m.media_id for update;
 perform member_internal.take_off(p_kind,p_item_id,'{}');
end $$;

-- The photos of an item in order, for a reader (null for a visitor) about whom the caller has asked can_see. Photos of an
-- owner who withdrew consent are left out, id and description too, except for that owner.
create function member_internal.item_photos(p_reader uuid,p_kind text,p_item_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('mediaId',u.media_id,'description',u.description,'width',m.width,'height',m.height) order by u.position,u.media_id),'[]')
 from public.member_media_uses u join public.member_media m on m.media_id=u.media_id
 where u.kind=p_kind and u.item_id=p_item_id and (m.owner_actor_id is not distinct from p_reader or not member_internal.has_withdrawn(m.owner_actor_id)) $$;
-- The same for the copy in a report: all of them. Only item_facts asks this, and only a moderator sees the copy.
create function member_internal.item_photos_for_report(p_kind text,p_item_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('mediaId',u.media_id,'description',u.description,'width',m.width,'height',m.height) order by u.position,u.media_id),'[]')
 from public.member_media_uses u join public.member_media m on m.media_id=u.media_id where u.kind=p_kind and u.item_id=p_item_id $$;

create function member_internal.remove_member_media(p_actor uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform 1 from public.member_media m where m.owner_actor_id=p_actor and m.deleted_at is null order by m.media_id for update;
 perform member_internal.drop_media(array(select m.media_id from public.member_media m where m.owner_actor_id=p_actor and m.deleted_at is null));
end $$;

-- 0200's, and an account that goes takes its photos along. When it stays, its cellar stays, and so do its photos and the
-- keys of its uploads, which hold no name.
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

alter table public.member_media enable row level security;
alter table public.member_media_uses enable row level security;
revoke all on public.member_media,public.member_media_uses from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.start_media_upload(uuid,jsonb),public.finish_media_upload(uuid,jsonb),public.delete_media(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.start_media_upload(uuid,jsonb),public.delete_media(uuid,jsonb) to authenticated;
grant execute on function public.finish_media_upload(uuid,jsonb) to service_role;
notify pgrst,'reload schema';
