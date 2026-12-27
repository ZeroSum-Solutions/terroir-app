-- Down 0206: 0205 as it was, faults included. 0206 stores no row of its own, so nothing is lost and nothing is refused.
-- While it is down nobody loads a photo, and the files of deleted photos stay in the bucket.
drop function public.read_media(uuid),public.public_read_media(uuid),public.read_my_media(uuid),public.claim_media_removals(integer),
 public.confirm_media_removed(uuid[]),member_internal.can_read_media(uuid,uuid);
create or replace function member_internal.photo_text_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(char_length(p) between 1 and 300 and p=btrim(p)
  and (select not bool_or(ascii(c)<32 or ascii(c) between 127 and 159) from unnest(string_to_array(p,null)) c),false) $$;
create or replace function member_internal.drop_media(p_media_ids uuid[]) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 delete from public.member_media_uses u where u.media_id=any(p_media_ids);
 delete from member_internal.requests r using public.member_media m where m.media_id=any(p_media_ids) and m.stored_at is null
  and r.actor_id=m.owner_actor_id and r.request_key=m.operation_key and r.kind='upload_media';
 update public.member_media m set deleted_at=clock_timestamp() where m.media_id=any(p_media_ids) and m.deleted_at is null;
end $$;
create or replace function member_internal.count_ok(p jsonb,p_most integer) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p)='number' and p::text ~ '^[1-9][0-9]{0,8}$' and p::text::integer<=p_most,false) $$;
create or replace function public.start_media_upload(p_operation_key uuid,p_command jsonb) returns jsonb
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
create or replace function member_internal.attach_media(p_actor uuid,p_kind text,p_item_id uuid,p_photos jsonb) returns void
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
create or replace function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
declare s record;
begin
 select * into s from member_internal.actor_standing(p_actor);
 if not s.joined then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 if not s.age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not s.consent_given then raise exception using errcode='42501',message='PEOPLE_CONSENT_NEEDED';end if;
 if member_internal.is_suspended(p_actor) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
 if p_kind is not null and not exists(select 1 from public.surface_switches w where w.kind=p_kind and w.is_on) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 perform member_internal.use_allowance(p_actor,p_action);
end $$;
drop function member_internal.assert_standing(uuid);
notify pgrst,'reload schema';
