-- Down 0181: refuse while any price was ever saved. Price history is never deleted. On a database without prices the
-- table and its functions go, with the stored answers of saves that changed nothing.
-- The list (0180), costs, stock and venue settings (0179) are not touched; 0179's currency rule counts costs only again.
lock table public.pilot_wine_prices,public.pilot_list_requests in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_wine_prices) then
 raise exception using errcode='55000',message='WINE_PRICES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.pilot_read_wine_prices(uuid,uuid,uuid[]);
drop function public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb);
drop function list_internal.price_json(uuid,bigint,text,text,timestamptz);
drop function list_internal.venue_instant(text,text);
drop function list_internal.price_line_valid(jsonb);
drop function list_internal.venue_terms(uuid,uuid);
drop function setup_internal.venue_money_currencies(uuid,uuid);
alter function setup_internal.venue_cost_currencies(uuid,uuid) rename to venue_money_currencies;
drop table public.pilot_wine_prices;
delete from public.pilot_list_requests where kind='set_prices';
alter table public.pilot_list_requests drop constraint pilot_list_requests_kind_check;
alter table public.pilot_list_requests add constraint pilot_list_requests_kind_check check(kind in ('remove','put_back','replace'));

notify pgrst,'reload schema';
