-- Down 0179: refuse while any venue has settings. They were chosen by a person and cannot be worked out again.
-- On a database without them the earlier definitions return; the stored replies of saves that left no row go too.
lock table public.pilot_venue_settings,public.pilot_setup_requests in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_venue_settings) then
 raise exception using errcode='55000',message='VENUE_SETTINGS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_setup_save_venue_settings(uuid,uuid,uuid,bigint,jsonb);
drop function public.pilot_read_venue_settings(uuid,uuid);
drop function setup_internal.venue_currency(uuid,uuid);
drop function setup_internal.venue_money_currencies(uuid,uuid);
drop function setup_internal.venue_settings_valid(jsonb);
drop function setup_internal.known_time_zone(text);
drop table public.pilot_venue_settings;
delete from public.pilot_setup_requests where kind='venue_settings';
alter table public.pilot_setup_requests drop constraint pilot_setup_requests_kind_check;
alter table public.pilot_setup_requests add constraint pilot_setup_requests_kind_check
 check(kind in ('create_restaurant','add_venue','add_wines'));
notify pgrst,'reload schema';
