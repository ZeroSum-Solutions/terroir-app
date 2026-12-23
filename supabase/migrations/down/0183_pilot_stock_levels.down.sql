-- Down 0183: refuse while any wine has a level or a history of one. A person chose them and they cannot be worked out again.
-- Without them the objects go, with the stored replies of saves that changed nothing.
-- The locks follow the order a save takes them: the grant gate, the stored replies, the level, its history.
select scope_internal.grant_membership_gate(true);
lock table public.pilot_stock_level_requests,public.pilot_stock_levels,public.pilot_stock_level_changes in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_stock_levels) or exists(select 1 from public.pilot_stock_level_changes) then
 raise exception using errcode='55000',message='STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_save_stock_level(uuid,uuid,uuid,uuid,bigint,integer);
drop function public.pilot_read_stock_levels(uuid,uuid,uuid);
drop function setup_internal.package_listed(uuid,uuid,uuid);
drop function setup_internal.may_set_stock_level(uuid,uuid,uuid);
drop table public.pilot_stock_level_requests;
drop table public.pilot_stock_level_changes;
drop table public.pilot_stock_levels;
notify pgrst,'reload schema';
