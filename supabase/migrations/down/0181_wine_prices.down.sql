-- Down 0181: remove selling prices. DESTRUCTIVE for prices: every recorded price and its history is dropped with the
-- table, and so are the stored answers of price saves. Back the table up first if any price is real.
-- The list (0180), costs, stock and venue settings (0179) are not touched; 0179's currency rule counts costs only again.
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
