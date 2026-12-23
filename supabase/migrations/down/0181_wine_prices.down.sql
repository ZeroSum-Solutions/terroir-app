-- Down 0181: refuse while 0186 is installed (run down/0186 first), and while any price or any stored answer of a price
-- save exists. Price history is never deleted, and without its answer a save sent twice would be done twice.
-- The list (0180), costs, stock and venue settings (0179) are not touched; 0179's currency rule counts costs only again.
do $$begin
 if exists(select 1 from pg_catalog.pg_attribute where attrelid='public.pilot_wine_prices'::regclass and attname='replaces_planned' and not attisdropped) then
 raise exception using errcode='55000',message='WINE_PRICES_DOWN_REQUIRES_DOWN_0186';end if;
end $$;
lock table public.pilot_list_requests,public.pilot_wine_prices in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_wine_prices) or exists(select 1 from public.pilot_list_requests where kind='set_prices') then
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
alter table public.pilot_list_requests drop constraint pilot_list_requests_kind_check;
alter table public.pilot_list_requests add constraint pilot_list_requests_kind_check check(kind in ('remove','put_back','replace'));

notify pgrst,'reload schema';
