-- Down 0180: refuse while any record of a replaced wine exists: which wine took whose place is history and cannot be
-- worked out again. On a database without one the list functions and the stored answers go. Approvals made or withdrawn
-- through them are ordinary 0151 rows and are kept, so the list itself does not change. Run after down/0181.
lock table public.pilot_list_replacements,public.pilot_list_requests in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_list_replacements) then
 raise exception using errcode='55000',message='WINE_LIST_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer);
drop function public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb);
drop function public.pilot_list_put_back(uuid,uuid,uuid,uuid);
drop function public.pilot_list_remove(uuid,uuid,uuid,uuid);
drop table public.pilot_list_replacements;
drop table public.pilot_list_requests;
drop schema list_internal cascade;

notify pgrst,'reload schema';
