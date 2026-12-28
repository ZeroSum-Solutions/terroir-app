-- Down 0218: the schema as it was before. It stops while anyone watches a wine: each person chose theirs, and nothing else holds them.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.wine_pages,public.lesson_versions,public.wine_watches,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.wine_watches) then
  raise exception using errcode='55000',message='WINE_WATCHES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its trigger on the profiles goes with the function below. Anything else that hangs on it is unknown here and stops the file.
do $$begin
 if exists(select 1 from pg_catalog.pg_depend d where d.refclassid='pg_catalog.pg_proc'::regclass and d.refobjid='member_internal.end_wine_watches()'::regprocedure
  and not (d.classid='pg_catalog.pg_trigger'::regclass and d.objid in (select t.oid from pg_catalog.pg_trigger t where t.tgrelid='public.member_profiles'::regclass and t.tgname='member_profiles_end_wine_watches_trg'))) then
  raise exception using errcode='2BP01',message='WINE_WATCHES_DOWN_FOUND_ANOTHER_DEPENDENT';end if;
end $$;
drop function member_internal.end_wine_watches() cascade;
drop function public.read_wine_story(uuid,uuid,text,text),public.read_watched_wines(),public.set_wine_watch(uuid,text,uuid),public.mark_story_read(uuid,uuid,text),
 public.public_wine_story(uuid,uuid,text),member_internal.story_view(public.member_profiles,uuid,uuid,text,text),member_internal.watch_view(uuid,uuid,timestamptz,timestamptz),
 member_internal.story_entries(uuid,uuid,timestamptz);
drop index public.lesson_versions_wines_idx;
drop table public.wine_watches;
delete from member_internal.requests where kind in ('story_watch','story_unwatch');
notify pgrst,'reload schema';
