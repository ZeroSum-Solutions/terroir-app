-- Down 0205: 0204 as it was. It stops while a photo is recorded or a file is in the bucket. The row of the bucket is held
-- first, so no file can land between the check and the end.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_media,public.member_media_uses in access exclusive mode nowait;
do $$begin
 perform 1 from storage.buckets b where b.id='member-media' for update nowait;
 if exists(select 1 from public.member_media) or exists(select 1 from storage.objects where bucket_id='member-media') then
  raise exception using errcode='55000',message='MEMBER_MEDIA_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace function member_internal.end_membership(p_actor uuid,p_account_goes boolean) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare gone uuid;
begin
 update public.member_profiles p set closed_at=greatest(clock_timestamp(),p.joined_at),display_name=null,version=p.version+1
  where p.actor_id=p_actor and p.closed_at is null returning p.member_id into gone;
 delete from member_internal.requests x where x.actor_id=p_actor;
 return gone is not null;
end $$;
drop function public.start_media_upload(uuid,jsonb),public.finish_media_upload(uuid,jsonb),public.delete_media(uuid,jsonb),
 member_internal.remove_member_media(uuid),member_internal.item_photos_for_report(text,uuid),member_internal.item_photos(uuid,text,uuid),
 member_internal.detach_media(text,uuid),member_internal.attach_media(uuid,text,uuid,jsonb),member_internal.take_off(text,uuid,uuid[]),member_internal.count_ok(jsonb,integer),member_internal.upload_receipt(public.member_media,boolean),
 member_internal.drop_media(uuid[]),member_internal.has_withdrawn(uuid),member_internal.own_actor();
drop table public.member_media_uses;
drop table public.member_media;
drop function member_internal.photo_text_ok(text);
delete from public.write_allowances where action='upload';
-- Storage refuses to delete a bucket unless this setting is on. The bucket was just seen to be empty.
do $$declare before text:=current_setting('storage.allow_delete_query',true);
begin
 perform pg_catalog.set_config('storage.allow_delete_query','true',true);
 delete from storage.buckets where id='member-media';
 perform pg_catalog.set_config('storage.allow_delete_query',coalesce(before,'false'),true);
end $$;
delete from member_internal.requests where kind in ('upload_media','delete_media');
notify pgrst,'reload schema';
