-- Down 0180: refuse while prices (0181) are installed, because they use this file's functions and stored answers.
-- Run down/0181 first. Refuse as well while any record of a replaced wine or any stored answer exists: which wine took
-- whose place cannot be worked out again, and without its answer a request sent twice would be done twice.
-- On a database without them the list functions go. Approvals made or withdrawn through them are ordinary 0151 rows
-- and are kept, so the list itself does not change.
do $$begin
 if to_regclass('public.pilot_wine_prices') is not null then
 raise exception using errcode='55000',message='WINE_LIST_DOWN_REQUIRES_DOWN_0181';end if;
end $$;
-- The grant gate comes first, as in every write here, so a write in progress finishes first.
select scope_internal.grant_membership_gate(true);
lock table public.pilot_list_requests,public.pilot_list_replacements in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_list_replacements) or exists(select 1 from public.pilot_list_requests) then
 raise exception using errcode='55000',message='WINE_LIST_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer);
drop function public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb);
drop function public.pilot_list_put_back(uuid,uuid,uuid,uuid);
drop function public.pilot_list_remove(uuid,uuid,uuid,uuid);
drop function list_internal.begin_write(text,uuid,uuid,uuid,jsonb);
drop function list_internal.refuse_open_use(public.pilot_catalog_approvals);
drop function list_internal.lock_listed(uuid,uuid,uuid);
drop function list_internal.wine(uuid);
drop function list_internal.fold(text);
drop function list_internal.require_reader(uuid,uuid);
drop function list_internal.reads_as_owner(uuid);
drop function list_internal.replay(uuid,text,uuid,jsonb);
drop table public.pilot_list_replacements;
drop table public.pilot_list_requests;
-- No cascade: anything a later migration left here stops the way back.
drop schema list_internal;

notify pgrst,'reload schema';
