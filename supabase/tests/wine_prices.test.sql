-- 0181 selling prices. Run as postgres against the bootstrapped candidate; rollback-only. Synthetic data only.
-- Needs 0179 (venue settings) and 0180. Two saves at the same moment are serialized on the business row; the race itself
-- is not staged here, because price rows cannot be deleted afterwards by a live test.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.user_id(i integer) returns uuid language sql immutable as $$ select ('f1811000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1812000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.user_id(i),'role','authenticated')::text,true) $$;
-- 1 owner, 2 manager, 3 server, 4 owner of another business.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at)
select pg_temp.user_id(i),'authenticated','authenticated','price-'||i||'@example.test','{}','{}',now(),now(),now() from generate_series(1,4) i;
create temporary table s_ids(name text primary key,id uuid not null);
create temporary table s_results(name text primary key,r jsonb not null);
grant all on s_ids,s_results to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select id from s_ids where name=p $$;
create function pg_temp.r(p text) returns jsonb language sql stable as $$ select r from s_results where name=p $$;
create function pg_temp.line(p_approval uuid,p_serving text,p_pour integer,p_expected uuid,p_amount text,p_tax text,p_starts text) returns jsonb language sql immutable as $$
 select jsonb_build_object('approvalId',p_approval,'serving',p_serving,'pourMl',p_pour,'expectedPriceId',p_expected,'amountMinor',p_amount,'taxBasis',p_tax,'startsAt',p_starts) $$;
create function pg_temp.save(k integer,p_currency text,p_lines jsonb) returns jsonb language sql as $$
 select public.pilot_set_wine_prices(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),p_currency,p_lines) $$;
create function pg_temp.bottle(k integer,p_expected uuid,p_amount text) returns jsonb language sql as $$
 select pg_temp.save(k,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,p_expected,p_amount,case when p_amount is not null then 'before_tax' end,null))) $$;
create function pg_temp.read() returns jsonb language sql as $$
 select public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[pg_temp.id('alpha-package'),pg_temp.id('beta-package')]) $$;
create function pg_temp.series(p_serving text,p_pour integer) returns jsonb language sql as $$
 select x.value from jsonb_array_elements(pg_temp.read()->'prices') x where x.value->>'packageId'=pg_temp.id('alpha-package')::text and x.value->>'serving'=p_serving
  and (x.value->>'pourMl')::integer is not distinct from p_pour $$;
create function pg_temp.local_time(p interval) returns text language sql as $$ select to_char((clock_timestamp()+p) at time zone 'Europe/Paris','YYYY-MM-DD"T"HH24:MI') $$;

set local role authenticated;
select pg_temp.as_user(1);
insert into s_results select 'create',public.pilot_setup_create_restaurant(pg_temp.key(1),'Price Bistro','Dining room',null);
insert into s_ids select 'business',(pg_temp.r('create')->>'businessId')::uuid;
insert into s_ids select 'venue',(pg_temp.r('create')->>'venueId')::uuid;
insert into s_ids select 'terrace',(public.pilot_setup_add_venue(pg_temp.key(2),pg_temp.id('business'),'Terrace',null)->>'venueId')::uuid;
insert into s_results select 'wines',public.pilot_setup_add_wines(pg_temp.key(3),pg_temp.id('business'),pg_temp.id('venue'),
 '[{"producer":"Synthetic","wine":"Alpha","vintageKind":"year","vintageYear":2019,"volumeMl":750},{"producer":"Synthetic","wine":"Beta","vintageKind":"non_vintage","volumeMl":750}]');
insert into s_ids select lower(w.value->>'wine'),(w.value->>'approvalId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
insert into s_ids select lower(w.value->>'wine')||'-package',(w.value->>'packageId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
select public.pilot_team_set_access(pg_temp.id('business'),pg_temp.id('venue'),'price-2@example.test','manager');
select public.pilot_team_set_access(pg_temp.id('business'),pg_temp.id('venue'),'price-3@example.test','server');
select pg_temp.as_user(4);
select public.pilot_setup_create_restaurant(pg_temp.key(4),'Other Bistro','Dining room',null);
select pg_temp.as_user(1);

-- No currency: no price, and nothing is guessed.
select is(pg_temp.read()->'currency','null'::jsonb,'a venue without settings has no currency');
select is(pg_temp.read()->'prices','[]'::jsonb,'a wine without a price has no row, never a zero');
select throws_ok($$select pg_temp.bottle(10,null,'4800')$$,'55000','LIST_CURRENCY_NOT_SET','no price before the venue has a currency');
reset role;
insert into public.pilot_venue_settings(venue_id,owner_tenant_id,currency,version,updated_at,updated_by_actor_id)
 select pg_temp.id('venue'),pg_temp.id('business'),'EUR',1,now(),a.id from public.actors a where a.auth_user_id=pg_temp.user_id(1);
set local role authenticated;

-- Who may save.
select pg_temp.as_user(2);
select throws_ok($$select pg_temp.bottle(10,null,'4800')$$,'42501','SETUP_NOT_OWNER','a manager cannot set a price');
select pg_temp.as_user(3);
select throws_ok($$select pg_temp.bottle(10,null,'4800')$$,'42501','SETUP_NOT_OWNER','a server cannot set a price');
select pg_temp.as_user(4);
select throws_ok($$select pg_temp.bottle(10,null,'4800')$$,'42501','SETUP_NOT_OWNER','another owner cannot set a price');
select throws_ok($$select pg_temp.read()$$,'42501','LIST_DENIED','another business cannot read prices');
select pg_temp.as_user(1);
select throws_ok($$select public.pilot_set_wine_prices(pg_temp.key(10),pg_temp.id('business'),pg_temp.id('terrace'),'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'4800','before_tax',null)))$$,
 '55000','LIST_CURRENCY_NOT_SET','the other venue has its own settings');

-- What a line may say.
select throws_ok(format($$select pg_temp.bottle(10,null,%L)$$,amount),'22023','SETUP_REQUEST_INVALID','an amount of '||amount||' is refused')
from unnest(array['0','-1','12.50','007','','1000000000000','1e3']) amount;
select throws_ok(format($$select pg_temp.save(10,'EUR',jsonb_build_array(%L::jsonb))$$,bad.line),'22023','SETUP_REQUEST_INVALID',bad.label)
from (values
 (pg_temp.line(pg_temp.id('alpha'),'glass',null,null,'900','before_tax',null),'a glass needs its size'),
 (pg_temp.line(pg_temp.id('alpha'),'bottle',150,null,'900','before_tax',null),'a bottle has no pour size'),
 (pg_temp.line(pg_temp.id('alpha'),'glass',5,null,'900','before_tax',null),'a five ml glass is refused'),
 (pg_temp.line(pg_temp.id('alpha'),'glass',751,null,'900','before_tax',null),'a glass larger than the bottle is refused'),
 (pg_temp.line(pg_temp.id('alpha'),'carafe',150,null,'900','before_tax',null),'an unknown way of selling is refused'),
 (pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'900',null,null),'a price says whether tax is in it'),
 (pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,null,'before_tax',null),'no price has no tax basis'),
 (pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'900','before_tax','tomorrow'),'a start that is no time is refused'),
 (pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'900','before_tax',null)||'{"cost":"1"}','an unknown field is refused'),
 (pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'900','before_tax',null)||'{"amountMinor":900}','an amount is text, not a number')) bad(line,label);
select throws_ok($$select pg_temp.save(10,'EUR','[]')$$,'22023','SETUP_REQUEST_INVALID','an empty save is refused');
select throws_ok($$select pg_temp.save(10,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'900','before_tax',null),pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'901','before_tax',null)))$$,
 '22023','SETUP_REQUEST_INVALID','the same price twice in one save is refused');
select throws_ok($$select pg_temp.save(10,'USD',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'900','before_tax',null)))$$,'PT409','LIST_CURRENCY_CHANGED','another currency is refused');

-- The first save, its replay, and several glass sizes.
insert into s_results select 'first',pg_temp.save(11,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'4800','before_tax',null),
 pg_temp.line(pg_temp.id('alpha'),'glass',150,null,'1100','before_tax',null),pg_temp.line(pg_temp.id('alpha'),'glass',75,null,'600','before_tax',null)));
insert into s_ids select 'first-bottle',(pg_temp.r('first')#>>'{lines,0,priceId}')::uuid;
select is(pg_temp.save(11,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'4800','before_tax',null),
 pg_temp.line(pg_temp.id('alpha'),'glass',150,null,'1100','before_tax',null),pg_temp.line(pg_temp.id('alpha'),'glass',75,null,'600','before_tax',null))),
 pg_temp.r('first')||'{"replayed":true}'::jsonb,'the same save sent twice gives the same answer');
select is(pg_temp.series('bottle',null)#>>'{current,amountMinor}','4800','the bottle price is in effect at once');
select is(pg_temp.series('glass',75)#>>'{current,amountMinor}','600','each glass size has its own price');
select is(jsonb_array_length(pg_temp.read()->'prices'),3,'the other wine still has no price');

-- A stale page, and all or nothing.
select throws_ok($$select pg_temp.bottle(12,null,'5000')$$,'PT409','LIST_PRICE_STALE','a save from before the first price is refused');
select throws_ok($$select pg_temp.save(12,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('beta'),'bottle',null,null,'3000','before_tax',null),pg_temp.line(pg_temp.id('alpha'),'bottle',null,null,'5000','before_tax',null)))$$,
 'PT409','LIST_PRICE_STALE','one stale line refuses the whole save');
select is(jsonb_array_length(pg_temp.read()->'prices'),3,'and saves none of it');
select is(pg_temp.bottle(13,pg_temp.id('first-bottle'),'4800')#>>'{lines,0,outcome}','unchanged','the same price again adds no row');
insert into s_ids select 'second-bottle',(pg_temp.bottle(14,pg_temp.id('first-bottle'),'5000')#>>'{lines,0,priceId}')::uuid;
select throws_ok($$select pg_temp.bottle(15,pg_temp.id('first-bottle'),'5200')$$,'PT409','LIST_PRICE_STALE','the older price can no longer be changed');
select is(pg_temp.series('bottle',null)->>'newestPriceId',pg_temp.id('second-bottle')::text,'an owner gets the price to name next');

-- Later prices need the venue's time zone.
select throws_ok($$select pg_temp.save(16,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,pg_temp.id('second-bottle'),'5500','before_tax','2030-01-01T10:00')))$$,
 '55000','LIST_TIME_ZONE_NOT_SET','a later start needs a time zone');
reset role;
update public.pilot_venue_settings set time_zone='Europe/Paris' where venue_id=pg_temp.id('venue');
select throws_ok($$select list_internal.venue_instant('2027-03-28T02:30','Europe/Paris')$$,'22023','LIST_START_INVALID','an hour the clocks skip is refused');
select throws_ok($$select list_internal.venue_instant('2027-02-30T12:00','Europe/Paris')$$,'22023','LIST_START_INVALID','a day that does not exist is refused');
select is(list_internal.venue_instant('2027-07-01T17:00','Europe/Paris'),'2027-07-01T15:00:00Z'::timestamptz,'a start is read in the venue time zone');
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok(format($$select pg_temp.save(16,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,pg_temp.id('second-bottle'),'5500','before_tax',%L)))$$,t),
 '22023','LIST_START_INVALID','a start in the past or over a year away is refused') from unnest(array[pg_temp.local_time('-1 day'),pg_temp.local_time('400 days')]) t;
insert into s_ids select 'planned',(pg_temp.save(17,'EUR',jsonb_build_array(pg_temp.line(pg_temp.id('alpha'),'bottle',null,pg_temp.id('second-bottle'),'5500','before_tax',pg_temp.local_time('2 days'))))#>>'{lines,0,priceId}')::uuid;
select is(pg_temp.series('bottle',null)#>>'{current,amountMinor}','5000','a later price is not in effect yet');
select is(pg_temp.series('bottle',null)#>>'{next,amountMinor}','5500','an owner sees it planned');
select pg_temp.as_user(3);
select is(pg_temp.series('bottle',null)#>>'{current,amountMinor}','5000','a server reads the price in effect');
select is(pg_temp.series('bottle',null)->'next','null'::jsonb,'a server does not see a planned price');
select is(pg_temp.series('bottle',null)->'newestPriceId','null'::jsonb,'or that there is one');
select ok(pg_temp.read()::text !~* 'cost|margin','no cost and no margin in the answer to a server');
select pg_temp.as_user(1);
select ok(pg_temp.read()::text !~* 'cost|margin','nor to an owner: margin is not made here');
-- Saving today's price from now cancels the planned one. The rows stay.
select is(pg_temp.bottle(18,pg_temp.id('planned'),'5000')#>>'{lines,0,outcome}','saved','keeping today''s price over a planned one is a save');
select is(pg_temp.series('bottle',null)->'next','null'::jsonb,'the planned price is cancelled');

-- Not sold this way any more.
insert into s_ids select 'off',(pg_temp.bottle(19,(pg_temp.series('bottle',null)->>'newestPriceId')::uuid,null)#>>'{lines,0,priceId}')::uuid;
select is(pg_temp.series('bottle',null)#>'{current,amountMinor}','null'::jsonb,'an owner sees that the bottle is no longer sold');
select pg_temp.as_user(3);
select ok(pg_temp.series('bottle',null) is null,'staff see no bottle price at all');
select pg_temp.as_user(1);

-- A removed wine takes no price; put back, its prices are there again.
insert into s_results select 'remove',public.pilot_list_remove(pg_temp.key(30),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('alpha'));
select throws_ok($$select pg_temp.bottle(31,pg_temp.id('off'),'5000')$$,'PT409','LIST_CHANGED','a removed wine takes no price');
select public.pilot_list_put_back(pg_temp.key(32),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('alpha'));
select is(pg_temp.series('glass',150)#>>'{current,amountMinor}','1100','a wine put back has its last prices');

-- History, reach, and the currency rule of 0179.
reset role;
select is((select array_agg(amount_minor order by ordinal) from public.pilot_wine_prices where package_id=pg_temp.id('alpha-package') and serving='bottle'),
 array[4800,5000,5500,5000,null]::bigint[],'every price that was ever saved is still there');
select throws_ok($$update public.pilot_wine_prices set amount_minor=1$$,'23514','STOCK_HISTORY_IMMUTABLE','a price cannot be changed');
select throws_ok($$delete from public.pilot_wine_prices$$,'23514','STOCK_HISTORY_IMMUTABLE','or deleted');
select throws_ok($$truncate public.pilot_wine_prices cascade$$,'23514','STOCK_HISTORY_IMMUTABLE','or truncated');
select ok(not has_table_privilege('authenticated','public.pilot_wine_prices','SELECT') and not has_table_privilege('anon','public.pilot_wine_prices','SELECT')
 and not has_table_privilege('service_role','public.pilot_wine_prices','SELECT'),'no API role reads the table');
select ok(not has_function_privilege('anon','public.pilot_read_wine_prices(uuid,uuid,uuid[])','EXECUTE') and not has_function_privilege('authenticated','setup_internal.venue_money_currencies(uuid,uuid)','EXECUTE'),
 'the functions are closed to everyone else');
select is(setup_internal.venue_money_currencies(pg_temp.id('business'),pg_temp.id('venue')),array['EUR'],'a price counts as recorded money');
select is(setup_internal.venue_cost_currencies(pg_temp.id('business'),pg_temp.id('venue')),array[]::text[],'without counting as a cost');

-- The guard of supabase/migrations/down/0181_wine_prices.down.sql, word for word.
select throws_ok($down$
do $$begin
 if exists(select 1 from public.pilot_wine_prices) then
 raise exception using errcode='55000',message='WINE_PRICES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
$down$,'55000','WINE_PRICES_DOWN_REQUIRES_NO_ROWS','the down migration never deletes price history');

select * from finish();
